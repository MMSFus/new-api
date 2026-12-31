package model

import (
	"errors"
	"strings"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
)

const (
	RefundReview     = "review"
	RefundProcessing = "processing"
	RefundSucceeded  = "succeeded"
	RefundRejected   = "rejected"
	RefundFailed     = "failed"
)

var ErrRefundChanged = common.NewMessage("Refund details changed. Refresh your billing history.")

// Keep payment success independent of the refund. Replayed payment callbacks
// must never credit the wallet again, even after a full refund.
type PancakeRefund struct {
	State       string `json:"state,omitempty" gorm:"type:varchar(24);index"`
	Reference   string `json:"reference,omitempty" gorm:"type:varchar(64)"`
	TicketID    string `json:"-" gorm:"type:varchar(128)"`
	Quota       int    `json:"quota,omitempty" gorm:"type:bigint"`
	Amount      string `json:"amount,omitempty" gorm:"type:varchar(64)"`
	Reason      string `json:"reason,omitempty" gorm:"type:text"`
	Rejection   string `json:"rejection,omitempty" gorm:"type:text"`
	RequestedAt int64  `json:"requested_at,omitempty"`
	Reviewer    int    `json:"reviewer,omitempty"`
	ReviewedAt  int64  `json:"reviewed_at,omitempty"`
	SubmittedAt int64  `json:"submitted_at,omitempty"`
	CompletedAt int64  `json:"completed_at,omitempty"`
}

type RefundOffer struct {
	Mode   string `json:"mode"`
	Quota  int    `json:"quota,omitempty"`
	Amount string `json:"amount,omitempty"`
}

// Use the original tax-inclusive payment in its original currency. Round down
// to whole minor units and leave sub-minor-unit credit in the user's wallet.
func (o *TopUp) refundOffer(now int64, b BalanceBuckets) *RefundOffer {
	if o.Status != common.TopUpStatusSuccess || o.PaymentProvider != PaymentProviderWaffoPancake || o.Amount <= 0 ||
		(o.Refund.State != "" && o.Refund.State != RefundFailed) {
		return nil
	}
	age := now - o.CompleteTime
	if age > pancakeReviewSeconds {
		return &RefundOffer{Mode: "expired"}
	}
	support := &RefundOffer{Mode: "support"}
	// An admin can settle a site-currency order from an authenticated merchant
	// query without an original mode-bearing webhook.
	verifiedByQuery := o.PancakeMode == "" && o.PricingSnapshot != "" && strings.HasPrefix(o.TradeNo, PancakeMCTradePrefix)
	if age < 0 || o.CompleteTime <= 0 || o.CreditQuota <= 0 ||
		o.PancakeStore == "" || o.PancakeStore != setting.WaffoPancakeStoreID ||
		(o.PancakeMode != "prod" && o.PancakeMode != "test" && !verifiedByQuery) ||
		o.ProviderOrderID == "" || o.ProviderPaymentID == "" ||
		setting.ValidateWaffoPancakeCurrency(o.Currency) != nil || b.funds == nil {
		return support
	}
	lot := b.funds.lot(o.Id)
	if lot == nil || lot.Left > o.CreditQuota {
		return support
	}
	available := min(lot.Left, b.Topup, b.Total())
	if available <= 0 {
		return &RefundOffer{Mode: "empty"}
	}
	paid, err := decimal.NewFromString(o.PaidAmount)
	scale := setting.WaffoPancakeCurrencyScale(o.Currency)
	if err != nil || !paid.IsPositive() || !paid.Equal(paid.Round(scale)) {
		return support
	}
	credit := decimal.NewFromInt(int64(o.CreditQuota))
	minor := paid.Shift(scale)
	money, _ := minor.Mul(decimal.NewFromInt(int64(available))).QuoRem(credit, 0)
	if money.IsZero() {
		return &RefundOffer{Mode: "small"}
	}
	quota, rem := money.Mul(credit).QuoRem(minor, 0)
	if !rem.IsZero() {
		quota = quota.Add(decimal.NewFromInt(1))
	}
	held, err := common.WalletQuotaFromDecimalStrict(quota)
	if err != nil || held <= 0 || held > available {
		return support
	}
	offer := &RefundOffer{Mode: "self", Quota: held, Amount: setting.FormatWaffoPancakeAmount(money.Shift(-scale), o.Currency)}
	if age > pancakeSelfServiceSeconds {
		offer.Mode = RefundReview
	}
	return offer
}

// AttachRefundOffers reads only the current user's wallet, including on the
// admin history page. Listing another user's orders never grants refund rights.
func AttachRefundOffers(userID int, orders []*TopUp) error {
	var wallet *BalanceBuckets
	now := common.GetTimestamp()
	for _, o := range orders {
		if o.UserId != userID || o.PaymentProvider != PaymentProviderWaffoPancake || o.Status != common.TopUpStatusSuccess {
			continue
		}
		if wallet == nil {
			var user User
			if err := DB.Select(balanceBucketColumns).First(&user, userID).Error; err != nil {
				return err
			}
			b := user.BalanceBuckets()
			funds, err := user.topupFunds(now)
			if err != nil {
				return err
			}
			b.funds = funds
			b = b.normalize(user.Quota)
			wallet = &b
		}
		o.RefundOffer = o.refundOffer(now, *wallet)
	}
	return nil
}

// Load the order before the wallet, matching the lock order used on payment.
// Bind every transition to the active reference, including provider callbacks.
func mutatePancakeRefund(trade string, owner int, fn func(*TopUp, *BalanceBuckets) error) (*TopUp, error) {
	if owner <= 0 || trade == "" {
		return nil, ErrRefundChanged
	}
	var order TopUp
	_, err := runBalanceTransaction(owner, func(tx *gorm.DB) (int, error) {
		order = TopUp{}
		err := lockForUpdate(tx).
			Where("trade_no = ? AND user_id = ?", trade, owner).
			Where("payment_provider = ? AND status = ?", PaymentProviderWaffoPancake, common.TopUpStatusSuccess).
			Take(&order).Error
		if err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return 0, ErrRefundChanged
			}
			return 0, err
		}
		prev := order.Refund
		delta, err := mutateUserBalanceTx(tx, owner, func(b *BalanceBuckets) error { return fn(&order, b) })
		if err != nil {
			return 0, err
		}
		if prev == order.Refund {
			return delta, nil
		}
		// Include zero values to clear the previous failed attempt on retry.
		result := tx.Model(&TopUp{}).
			Where("id = ? AND COALESCE(refund_state, '') = ? AND COALESCE(refund_reference, '') = ?", order.Id, prev.State, prev.Reference).
			Select("refund_state", "refund_reference", "refund_ticket_id", "refund_quota", "refund_amount",
				"refund_reason", "refund_rejection", "refund_requested_at", "refund_reviewer",
				"refund_reviewed_at", "refund_submitted_at", "refund_completed_at").
			Updates(&order)
		if result.Error != nil {
			return 0, result.Error
		}
		if result.RowsAffected != 1 {
			return 0, ErrRefundChanged
		}
		return delta, nil
	})
	if err != nil {
		return nil, err
	}
	return &order, nil
}

// The client echoes the displayed quote only as an optimistic concurrency
// check. All amounts, eligibility and authorization are derived under lock.
func RequestPancakeRefund(userID int, trade, reason string, expected RefundOffer) (*TopUp, error) {
	reason = strings.TrimSpace(reason)
	if utf8.RuneCountInString(reason) > 500 || (expected.Mode == RefundReview && reason == "") {
		return nil, common.NewMessage("Enter a reason of up to 500 characters.")
	}
	return mutatePancakeRefund(trade, userID, func(o *TopUp, b *BalanceBuckets) error {
		now := common.GetTimestamp()
		offer := o.refundOffer(now, *b)
		if offer == nil || *offer != expected || offer.Quota <= 0 || (offer.Mode != "self" && offer.Mode != RefundReview) {
			return ErrRefundChanged
		}
		o.Refund = PancakeRefund{State: RefundReview, Reference: common.GetUUID(), Quota: offer.Quota, Amount: offer.Amount, Reason: reason, RequestedAt: now}
		if offer.Mode == "self" {
			o.Refund.State = RefundProcessing
			o.Refund.SubmittedAt = now
		}
		b.Topup -= offer.Quota
		b.funds.lot(o.Id).Left -= offer.Quota
		b.funds.Held += offer.Quota
		return nil
	})
}

func (o *TopUp) finishRefund(b *BalanceBuckets, state string) error {
	r := &o.Refund
	if r.Quota <= 0 || r.Quota > b.funds.Held {
		return ErrRefundChanged
	}
	b.funds.Held -= r.Quota
	if state != RefundSucceeded {
		b.restoreTopup(common.BalanceLedgerEntry{Bucket: common.BalanceBucketTopup, TopupID: o.Id, Amount: r.Quota})
	}
	r.State, r.CompletedAt = state, common.GetTimestamp()
	return nil
}

// Review the amount held at submission even if the 14-day window has since ended.
func ReviewPancakeRefund(adminID int, order *TopUp, reference, decision, reason string) (*TopUp, error) {
	if adminID <= 0 || adminID == order.UserId || reference == "" || (decision != "approve" && decision != "reject") {
		return nil, ErrRefundChanged
	}
	reason = strings.TrimSpace(reason)
	if decision == "reject" && (reason == "" || utf8.RuneCountInString(reason) > 500) {
		return nil, common.NewMessage("Enter a reason of up to 500 characters.")
	}
	return mutatePancakeRefund(order.TradeNo, order.UserId, func(o *TopUp, b *BalanceBuckets) error {
		r := &o.Refund
		if r.State != RefundReview || r.Reference != reference {
			return ErrRefundChanged
		}
		r.Reviewer, r.ReviewedAt = adminID, common.GetTimestamp()
		if decision == "reject" {
			r.Rejection = reason
			return o.finishRefund(b, RefundRejected)
		}
		r.State, r.SubmittedAt = RefundProcessing, r.ReviewedAt
		return nil
	})
}

// RecordPancakeRefundResult accepts an asynchronous webhook before or after
// the API response. Repeated or delayed notifications cannot release a hold twice.
func RecordPancakeRefundResult(order *TopUp, ticket, state string) (*TopUp, error) {
	return mutatePancakeRefund(order.TradeNo, order.UserId, func(o *TopUp, b *BalanceBuckets) error {
		r := &o.Refund
		if r.Reference == "" || r.Reference != order.Refund.Reference || r.State != RefundProcessing {
			return nil
		}
		if ticket != "" {
			if r.TicketID != "" && ticket != r.TicketID {
				return ErrRefundChanged
			}
			r.TicketID = ticket
		}
		switch state {
		case RefundProcessing:
			return nil
		case RefundSucceeded, RefundFailed:
			return o.finishRefund(b, state)
		default:
			return ErrRefundChanged
		}
	})
}

// Review queues include older pending requests until a decision is made.
func ListPancakeRefunds(page *common.PageInfo, keyword string) (orders []*TopUp, total int64, err error) {
	q := DB.Model(&TopUp{}).Where("payment_provider = ? AND refund_state IN ?", PaymentProviderWaffoPancake, []string{RefundReview, RefundProcessing})
	if keyword != "" {
		pattern, patternErr := sanitizeLikePattern(keyword)
		if patternErr != nil {
			return nil, 0, patternErr
		}
		q = q.Where("trade_no LIKE ? ESCAPE '!'", pattern)
	}
	if err = q.Count(&total).Error; err != nil {
		return
	}
	err = q.Order("refund_requested_at ASC, id ASC").Limit(page.GetPageSize()).Offset(page.GetStartIdx()).Find(&orders).Error
	return
}
