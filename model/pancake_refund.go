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
	RefundAdminForce   = "force"
	RefundAdminRequest = "request"

	RefundReview       = "review"
	RefundAwaitingUser = "awaiting_user"
	RefundProcessing   = "processing"
	RefundSucceeded    = "succeeded"
	RefundRejected     = "rejected"
	RefundFailed       = "failed"
)

var pendingPancakeRefundStates = []string{RefundReview, RefundAwaitingUser, RefundProcessing}

var ErrRefundChanged = common.NewMessage("Refund details changed. Refresh your billing history.")

// Keep payment success independent of the refund. Replayed payment callbacks
// must never credit the wallet again, even after a full refund.
type PancakeRefund struct {
	// Empty for customer-initiated refunds, including records predating staff issuance.
	AdminMode   string `json:"admin_mode,omitempty" gorm:"type:varchar(16)"`
	Initiator   int    `json:"-"`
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
	Mode              string `json:"mode"`
	Quota             int    `json:"quota,omitempty"`
	Amount            string `json:"amount,omitempty"`
	PreviousReference string `json:"previous_reference,omitempty"`
}

func (o *TopUp) canStartPancakeRefund() bool {
	return o.Status == common.TopUpStatusSuccess && o.PaymentProvider == PaymentProviderWaffoPancake && o.Amount > 0 &&
		(o.Refund.State == "" || o.Refund.State == RefundFailed)
}

// Use the original tax-inclusive payment in its original currency. Round down
// to whole minor units and leave sub-minor-unit credit in the user's wallet.
func (o *TopUp) refundOffer(now int64, b BalanceBuckets) *RefundOffer {
	if !o.canStartPancakeRefund() {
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

// AttachRefundOffers limits ordinary history and token-based reads to the viewer's own wallet.
func AttachRefundOffers(userID int, orders []*TopUp) error {
	return attachRefundOffers(userID, orders, false)
}

// AttachAdminRefundOffers only exposes executable quotes for other wallets.
// An administrator's own purchases keep the customer rules.
func AttachAdminRefundOffers(adminID int, orders []*TopUp) error {
	if adminID <= 0 {
		return ErrRefundChanged
	}
	return attachRefundOffers(adminID, orders, true)
}

// Load the wallets for a page in one read. Skip closed orders and avoid
// loading old wallets whose per-order allocations have already expired.
func attachRefundOffers(viewerID int, orders []*TopUp, admin bool) error {
	now := common.GetTimestamp()
	byOwner := make(map[int][]*TopUp)
	var ids []int
	for _, o := range orders {
		o.RefundOffer = nil
		if o.UserId <= 0 || (!admin && o.UserId != viewerID) || !o.canStartPancakeRefund() {
			continue
		}
		if now-o.CompleteTime > pancakeReviewSeconds {
			if o.UserId == viewerID {
				o.RefundOffer = &RefundOffer{Mode: "expired"}
			}
			continue
		}
		if _, ok := byOwner[o.UserId]; !ok {
			ids = append(ids, o.UserId)
		}
		byOwner[o.UserId] = append(byOwner[o.UserId], o)
	}
	if len(ids) == 0 {
		return nil
	}
	var users []User
	if err := DB.Select(append([]string{"id"}, balanceBucketColumns...)).Where("id IN ?", ids).Find(&users).Error; err != nil {
		return err
	}
	for i := range users {
		user := &users[i]
		funds, err := user.topupFunds(now)
		if err != nil {
			if user.Id == viewerID {
				return err
			}
			// One invalid allocation must not hide unrelated users' orders.
			continue
		}
		b := user.BalanceBuckets()
		b.funds = funds
		b = b.normalize(user.Quota)
		for _, o := range byOwner[user.Id] {
			o.RefundOffer = o.refundOfferFor(now, b, admin && user.Id != viewerID)
		}
	}
	return nil
}

// The last failed reference binds a retry to the attempt the operator saw.
// An old confirmation cannot start another refund just after a fast failure.
func (o *TopUp) refundOfferFor(now int64, b BalanceBuckets, admin bool) *RefundOffer {
	offer := o.refundOffer(now, b)
	if !admin {
		return offer
	}
	if offer == nil || (offer.Mode != "self" && offer.Mode != RefundReview) {
		return nil
	}
	offer.Mode = "admin"
	offer.PreviousReference = o.Refund.Reference
	return offer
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
			Select("refund_state", "refund_admin_mode", "refund_initiator", "refund_reference", "refund_ticket_id", "refund_quota", "refund_amount",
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
	return requestPancakeRefund(userID, 0, "", trade, reason, expected)
}

// IssuePancakeRefund lets staff initiate a refund on another wallet. The
// controller resolves the owner from the order and the transaction checks it again.
func IssuePancakeRefund(adminID int, order *TopUp, mode, reason string, expected RefundOffer) (*TopUp, error) {
	if adminID <= 0 || order == nil || adminID == order.UserId || (mode != RefundAdminForce && mode != RefundAdminRequest) {
		return nil, ErrRefundChanged
	}
	return requestPancakeRefund(order.UserId, adminID, mode, order.TradeNo, reason, expected)
}

// Only the administrator endpoint supplies adminID. The offer is a confirmation,
// never the authority to bypass review or to choose how much credit to hold.
func requestPancakeRefund(userID, adminID int, adminMode, trade, reason string, expected RefundOffer) (*TopUp, error) {
	reason = strings.TrimSpace(reason)
	if utf8.RuneCountInString(reason) > 500 || (reason == "" && (adminID > 0 || expected.Mode == RefundReview)) {
		return nil, common.NewMessage("Enter a reason of up to 500 characters.")
	}
	return mutatePancakeRefund(trade, userID, func(o *TopUp, b *BalanceBuckets) error {
		now := common.GetTimestamp()
		offer := o.refundOfferFor(now, *b, adminID > 0)
		if offer == nil || *offer != expected || offer.Quota <= 0 {
			return ErrRefundChanged
		}
		o.Refund = PancakeRefund{State: RefundReview, AdminMode: adminMode, Initiator: adminID, Reference: common.GetUUID(), Quota: offer.Quota, Amount: offer.Amount, Reason: reason, RequestedAt: now}
		if adminMode == RefundAdminRequest {
			o.Refund.State = RefundAwaitingUser
		}
		if adminMode == RefundAdminForce {
			o.Refund.Reviewer, o.Refund.ReviewedAt = adminID, now
		}
		if adminMode == RefundAdminForce || offer.Mode == "self" {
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
	if adminID <= 0 || order == nil || adminID == order.UserId {
		return nil, ErrRefundChanged
	}
	return decidePancakeRefund(adminID, order.UserId, order.TradeNo, reference, decision, reason)
}

// RespondPancakeRefund always scopes the locked order to the signed-in owner.
func RespondPancakeRefund(userID int, trade, reference, decision, reason string) (*TopUp, error) {
	return decidePancakeRefund(userID, userID, trade, reference, decision, reason)
}

// A customer may only answer a staff request. Staff may only review a customer
// request. Check the direction against the locked row before spending the hold.
func decidePancakeRefund(actorID, ownerID int, trade, reference, decision, reason string) (*TopUp, error) {
	if reference == "" || (decision != "approve" && decision != "reject") {
		return nil, ErrRefundChanged
	}
	reason = strings.TrimSpace(reason)
	if decision == "reject" && (reason == "" || utf8.RuneCountInString(reason) > 500) {
		return nil, common.NewMessage("Enter a reason of up to 500 characters.")
	}
	return mutatePancakeRefund(trade, ownerID, func(o *TopUp, b *BalanceBuckets) error {
		r := &o.Refund
		if r.Reference != reference {
			return ErrRefundChanged
		}
		if actorID == ownerID {
			if r.State != RefundAwaitingUser || r.AdminMode != RefundAdminRequest || r.Initiator <= 0 || r.Initiator == ownerID {
				return ErrRefundChanged
			}
		} else if r.State != RefundReview || r.AdminMode != "" {
			return ErrRefundChanged
		}
		r.Reviewer, r.ReviewedAt = actorID, common.GetTimestamp()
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
	q := DB.Model(&TopUp{}).Where("payment_provider = ? AND refund_state IN ?", PaymentProviderWaffoPancake, pendingPancakeRefundStates)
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

// PendingPancakeConfirmation surfaces the oldest hold requiring the owner's
// decision, even when the payment has fallen off the first history page.
func PendingPancakeConfirmation(userID int) (*TopUp, error) {
	if userID <= 0 {
		return nil, ErrRefundChanged
	}
	var order TopUp
	result := DB.Where("user_id = ? AND status = ? AND payment_provider = ?", userID, common.TopUpStatusSuccess, PaymentProviderWaffoPancake).
		Where("refund_state = ? AND refund_admin_mode = ?", RefundAwaitingUser, RefundAdminRequest).
		Order("refund_requested_at ASC, id ASC").Limit(1).Find(&order)
	if result.Error != nil || result.RowsAffected == 0 {
		return nil, result.Error
	}
	return &order, nil
}
