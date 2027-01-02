package model

import (
	"strings"
	"sync"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestPancakeRefundEligibility(t *testing.T) {
	store := setting.WaffoPancakeStoreID
	setting.WaffoPancakeStoreID = "store"
	t.Cleanup(func() { setting.WaffoPancakeStoreID = store })
	o := TopUp{Id: 1, Status: common.TopUpStatusSuccess, PaymentProvider: PaymentProviderWaffoPancake, Amount: 5, CreditQuota: 300, Currency: "USD", PaidAmount: "10.00", PancakeMode: "prod", PancakeStore: "store", ProviderOrderID: "ord", ProviderPaymentID: "pay", CompleteTime: 1000}
	b := BalanceBuckets{Topup: 101, Gift: 3000, funds: &topupFunds{Lots: []topupLot{{OrderID: 1, Left: 101}}}}
	for _, tc := range []struct {
		seconds int64
		mode    string
	}{{0, "self"}, {72 * 3600, "self"}, {72*3600 + 1, "review"}, {14 * 86400, "review"}, {14*86400 + 1, "expired"}, {-1, "support"}} {
		offer := o.refundOffer(o.CompleteTime+tc.seconds, b)
		require.NotNil(t, offer)
		assert.Equal(t, tc.mode, offer.Mode)
	}
	assert.Equal(t, &RefundOffer{Mode: "self", Quota: 101, Amount: "3.36"}, o.refundOffer(1001, b))
	o.Currency = "JPY"
	assert.Equal(t, &RefundOffer{Mode: "self", Quota: 90, Amount: "3"}, o.refundOffer(1001, b))
	b.funds.Lots[0].Left = 1
	assert.Equal(t, "small", o.refundOffer(1001, b).Mode)
	b.funds.Lots[0].Left = 0
	assert.Equal(t, "empty", o.refundOffer(1001, b).Mode)
	b.funds = nil
	assert.Equal(t, "support", o.refundOffer(1001, b).Mode)
	o.PaymentProvider = PaymentProviderWaffo
	assert.Nil(t, o.refundOffer(1001, b))
	o.PaymentProvider = PaymentProviderWaffoPancake
	o.Amount = 0
	assert.Nil(t, o.refundOffer(1001, b))
	o.Amount = 5
	o.Status = common.TopUpStatusPending
	assert.Nil(t, o.refundOffer(1001, b))
	assert.NoError(t, validateOptionValue("SupportEmail", ""))
	assert.NoError(t, validateOptionValue("SupportEmail", "help@example.org"))
	assert.Error(t, validateOptionValue("SupportEmail", "help@example.org?bcc=other@example.org"))
}

// Settle a regular (non-MC) order through the same path as its verified webhook.
func paidPancakeOrder(t *testing.T, user int, trade string) *TopUp {
	t.Helper()
	o := &TopUp{UserId: user, TradeNo: trade, Amount: 1, Money: 10, Currency: "USD", PaymentProvider: PaymentProviderWaffoPancake, PaymentMethod: PaymentMethodWaffoPancake, Status: common.TopUpStatusPending, CreateTime: common.GetTimestamp()}
	require.NoError(t, o.Insert())
	payment := &VerifiedPancakePayment{Mode: "test", Store: setting.WaffoPancakeStoreID, ID: "pay_" + trade, OrderID: "ord_" + trade, Currency: "USD", PaidAmount: "10.00"}
	require.NoError(t, CompletePancakePayment(trade, payment))
	o = GetTopUpByTradeNo(trade)
	require.NotNil(t, o)
	require.Equal(t, 100, o.CreditQuota)
	return o
}

func TestPancakeRefundWalletMatrix(t *testing.T) {
	oldUnit, oldStore := common.QuotaPerUnit, setting.WaffoPancakeStoreID
	common.QuotaPerUnit = 100
	setting.WaffoPancakeStoreID = "store"
	t.Cleanup(func() { common.QuotaPerUnit, setting.WaffoPancakeStoreID = oldUnit, oldStore })
	useGroupBalanceBuckets(t, `{"cash":["topup"]}`)
	for _, dialect := range []string{"sqlite", "mysql", "postgres"} {
		t.Run(dialect, func(t *testing.T) {
			db := setupChannelCostDialect(t, dialect)
			if dialect == "sqlite" {
				sqlDB, err := db.DB()
				require.NoError(t, err)
				sqlDB.SetMaxOpenConns(1)
			}
			require.NoError(t, db.AutoMigrate(&User{}))
			t.Cleanup(func() { require.NoError(t, db.Migrator().DropTable(&User{})) })
			u := createBalanceTestUser(t, "cash", BalanceBuckets{Gift: 200, Debt: -10})
			a := paidPancakeOrder(t, u.Id, "first")
			require.NoError(t, CreditUserBalance(u.Id, common.BalanceBucketTopup, 20))
			b := paidPancakeOrder(t, u.Id, "second")
			require.NoError(t, AttachRefundOffers(u.Id, []*TopUp{a, b}))
			assert.Equal(t, &RefundOffer{Mode: "self", Amount: "9.00", Quota: 90}, a.RefundOffer)
			before := *b.RefundOffer
			ledger, err := ReserveUserBalance(u.Id, "cash", 150)
			require.NoError(t, err)
			var combined common.BalanceLedger
			combined.Append(ledger)
			require.NoError(t, RefundUserBalanceWithLedger(u.Id, "cash", &combined, 10))
			require.NoError(t, AttachRefundOffers(u.Id, []*TopUp{a, b}))
			assert.Equal(t, "empty", a.RefundOffer.Mode)
			require.Equal(t, &RefundOffer{Mode: "self", Amount: "7.00", Quota: 70}, b.RefundOffer)
			_, err = RequestPancakeRefund(u.Id, b.TradeNo, "", before)
			require.ErrorIs(t, err, ErrRefundChanged)
			_, err = RequestPancakeRefund(u.Id+1, b.TradeNo, "", *b.RefundOffer)
			require.ErrorIs(t, err, ErrRefundChanged)
			held, err := RequestPancakeRefund(u.Id, b.TradeNo, "", *b.RefundOffer)
			require.NoError(t, err)
			require.Equal(t, RefundProcessing, held.Refund.State)
			require.Equal(t, BalanceBuckets{Gift: 200}, loadBalance(t, u.Id))
			_, err = RequestPancakeRefund(u.Id, b.TradeNo, "", *b.RefundOffer)
			require.ErrorIs(t, err, ErrRefundChanged)
			_, err = ReserveUserBalance(u.Id, "cash", 1)
			assert.ErrorIs(t, err, ErrInsufficientGroupBalance)
			assert.ErrorIs(t, CreditUserBalance(u.Id, common.BalanceBucketGift, common.MaxWalletQuota-200), ErrWalletQuotaLimitExceeded)
			assert.ErrorIs(t, ValidateTopUpQuotaCapacity(u.Id, common.MaxWalletQuota-200), ErrTopUpQuotaLimitExceeded)
			require.NoError(t, ValidateTopUpQuotaCapacity(u.Id, common.MaxWalletQuota-270))
			for range 2 {
				_, err = RecordPancakeRefundResult(held, "ticket", RefundSucceeded)
				require.NoError(t, err)
			}
			_, err = RecordPancakeRefundResult(held, "ticket", RefundFailed)
			require.NoError(t, err)
			require.NoError(t, RechargeWaffoPancake(b.TradeNo))
			assert.Equal(t, RefundSucceeded, GetTopUpByTradeNo(b.TradeNo).Refund.State)
			assert.Equal(t, BalanceBuckets{Gift: 200}, loadBalance(t, u.Id))

			c := paidPancakeOrder(t, u.Id, "review")
			require.NoError(t, db.Model(c).Update("complete_time", common.GetTimestamp()-4*86400).Error)
			require.NoError(t, AttachRefundOffers(u.Id, []*TopUp{c}))
			require.Equal(t, RefundReview, c.RefundOffer.Mode)
			for _, reason := range []string{" ", strings.Repeat("a", 501)} {
				_, err = RequestPancakeRefund(u.Id, c.TradeNo, reason, *c.RefundOffer)
				require.Error(t, err)
			}
			pending, err := RequestPancakeRefund(u.Id, c.TradeNo, "  用户原因  ", *c.RefundOffer)
			require.NoError(t, err)
			stored := GetTopUpByTradeNo(c.TradeNo)
			require.Equal(t, RefundReview, stored.Refund.State)
			assert.Equal(t, "用户原因", stored.Refund.Reason)
			_, err = ReviewPancakeRefund(u.Id, pending, pending.Refund.Reference, "approve", "")
			require.Error(t, err)
			_, err = ReviewPancakeRefund(u.Id+1, pending, pending.Refund.Reference, "reject", " ")
			require.Error(t, err)
			rejected, err := ReviewPancakeRefund(u.Id+1, pending, pending.Refund.Reference, "reject", "已核查")
			require.NoError(t, err)
			assert.Equal(t, RefundRejected, rejected.Refund.State)
			assert.Equal(t, "已核查", GetTopUpByTradeNo(c.TradeNo).Refund.Rejection)
			_, err = ReviewPancakeRefund(u.Id+1, pending, pending.Refund.Reference, "approve", "")
			require.Error(t, err)
			assert.Equal(t, BalanceBuckets{Gift: 200, Topup: 100}, loadBalance(t, u.Id))

			d := paidPancakeOrder(t, u.Id, "approve")
			require.NoError(t, db.Model(d).Update("complete_time", common.GetTimestamp()-5*86400).Error)
			require.NoError(t, AttachRefundOffers(u.Id, []*TopUp{d}))
			pending, err = RequestPancakeRefund(u.Id, d.TradeNo, "原因", *d.RefundOffer)
			require.NoError(t, err)
			approved, err := ReviewPancakeRefund(u.Id+1, pending, pending.Refund.Reference, "approve", "")
			require.NoError(t, err)
			require.Equal(t, RefundProcessing, approved.Refund.State)
			for range 2 {
				_, err = RecordPancakeRefundResult(approved, "ticket2", RefundFailed)
				require.NoError(t, err)
			}
			assert.Equal(t, BalanceBuckets{Gift: 200, Topup: 200}, loadBalance(t, u.Id))

			t.Run("staff issue only the unused portion and must reconfirm a failed attempt", func(t *testing.T) {
				buyer := createBalanceTestUser(t, "cash", BalanceBuckets{Gift: 80})
				admin := createBalanceTestUser(t, "cash", BalanceBuckets{})
				order := paidPancakeOrder(t, buyer.Id, "admin-issue")
				own := paidPancakeOrder(t, admin.Id, "admin-own")
				require.NoError(t, db.Model(order).Update("complete_time", common.GetTimestamp()-5*86400).Error)
				page := []*TopUp{order, own}
				require.NoError(t, AttachAdminRefundOffers(admin.Id, page))
				require.Equal(t, &RefundOffer{Mode: "admin", Amount: "10.00", Quota: 100}, order.RefundOffer)
				require.Equal(t, "self", own.RefundOffer.Mode)
				original := *order.RefundOffer
				for _, id := range []int{0, buyer.Id} {
					_, err := IssuePancakeRefund(id, order, RefundAdminForce, "refund", original)
					require.ErrorIs(t, err, ErrRefundChanged)
				}
				for _, reason := range []string{"  ", strings.Repeat("字", 501)} {
					_, err := IssuePancakeRefund(admin.Id, order, RefundAdminForce, reason, original)
					require.Error(t, err)
				}
				_, err := RequestPancakeRefund(buyer.Id, order.TradeNo, "refund", original)
				require.ErrorIs(t, err, ErrRefundChanged)
				_, err = ReserveUserBalance(buyer.Id, "cash", 25)
				require.NoError(t, err)
				_, err = IssuePancakeRefund(admin.Id, order, RefundAdminForce, "refund", original)
				require.ErrorIs(t, err, ErrRefundChanged)
				require.NoError(t, AttachAdminRefundOffers(admin.Id, page))
				quote := RefundOffer{Mode: "admin", Amount: "7.50", Quota: 75}
				require.Equal(t, &quote, order.RefundOffer)
				held, err := IssuePancakeRefund(admin.Id, order, RefundAdminForce, "  退还未用余额  ", quote)
				require.NoError(t, err)
				r := GetTopUpByTradeNo(order.TradeNo).Refund
				assert.Equal(t, RefundProcessing, r.State)
				assert.Equal(t, RefundAdminForce, r.AdminMode)
				assert.Equal(t, admin.Id, r.Initiator)
				assert.Equal(t, admin.Id, r.Reviewer)
				assert.Equal(t, "退还未用余额", r.Reason)
				assert.NotZero(t, r.SubmittedAt)
				assert.Equal(t, r.SubmittedAt, r.ReviewedAt)
				assert.Equal(t, BalanceBuckets{Gift: 80}, loadBalance(t, buyer.Id))
				assert.Equal(t, 100, loadBalance(t, admin.Id).Topup)
				failed, err := RecordPancakeRefundResult(held, "ticket-1", RefundFailed)
				require.NoError(t, err)
				assert.Equal(t, 75, loadBalance(t, buyer.Id).Topup)
				_, err = IssuePancakeRefund(admin.Id, order, RefundAdminForce, "refund", quote)
				require.ErrorIs(t, err, ErrRefundChanged)
				require.NoError(t, AttachAdminRefundOffers(admin.Id, []*TopUp{failed}))
				require.Equal(t, r.Reference, failed.RefundOffer.PreviousReference)
				retry, err := IssuePancakeRefund(admin.Id, failed, RefundAdminForce, "retry", *failed.RefundOffer)
				require.NoError(t, err)
				require.NotEqual(t, r.Reference, retry.Refund.Reference)
				for range 2 {
					_, err = RecordPancakeRefundResult(retry, "ticket-2", RefundSucceeded)
					require.NoError(t, err)
				}
				_, err = IssuePancakeRefund(admin.Id, failed, RefundAdminForce, "repeat", *failed.RefundOffer)
				require.ErrorIs(t, err, ErrRefundChanged)
				assert.Equal(t, BalanceBuckets{Gift: 80}, loadBalance(t, buyer.Id))
			})
			t.Run("only the owner may decline a staff request and recover the unused credit once", func(t *testing.T) {
				buyer := createBalanceTestUser(t, "cash", BalanceBuckets{Gift: 20})
				o := paidPancakeOrder(t, buyer.Id, "admin-request")
				admin := buyer.Id + 1
				require.NoError(t, AttachAdminRefundOffers(admin, []*TopUp{o}))
				original := *o.RefundOffer
				for _, mode := range []string{"", "self", "admin"} {
					_, err := IssuePancakeRefund(admin, o, mode, "refund", original)
					require.ErrorIs(t, err, ErrRefundChanged)
				}
				_, err := ReserveUserBalance(buyer.Id, "cash", 30)
				require.NoError(t, err)
				_, err = IssuePancakeRefund(admin, o, RefundAdminRequest, "refund", original)
				require.ErrorIs(t, err, ErrRefundChanged)
				require.NoError(t, AttachAdminRefundOffers(admin, []*TopUp{o}))
				held, err := IssuePancakeRefund(admin, o, RefundAdminRequest, "  duplicate  ", *o.RefundOffer)
				require.NoError(t, err)
				r := GetTopUpByTradeNo(o.TradeNo).Refund
				require.Equal(t, RefundAwaitingUser, r.State)
				assert.Equal(t, RefundAdminRequest, r.AdminMode)
				assert.Equal(t, admin, r.Initiator)
				assert.Equal(t, "duplicate", r.Reason)
				assert.Equal(t, "7.00", r.Amount)
				assert.Equal(t, 70, r.Quota)
				assert.Zero(t, r.Reviewer)
				assert.Zero(t, r.SubmittedAt)
				assert.Equal(t, BalanceBuckets{Gift: 20}, loadBalance(t, buyer.Id))
				for _, decision := range []string{"approve", "reject"} {
					_, err = ReviewPancakeRefund(admin+1, held, r.Reference, decision, "no")
					require.ErrorIs(t, err, ErrRefundChanged)
					_, err = RespondPancakeRefund(admin, o.TradeNo, r.Reference, decision, "no")
					require.ErrorIs(t, err, ErrRefundChanged)
				}
				_, err = RespondPancakeRefund(buyer.Id, o.TradeNo, "stale", "approve", "")
				require.ErrorIs(t, err, ErrRefundChanged)
				for _, reason := range []string{"  ", strings.Repeat("字", 501)} {
					_, err = RespondPancakeRefund(buyer.Id, o.TradeNo, r.Reference, "reject", reason)
					require.Error(t, err)
				}
				_, err = RecordPancakeRefundResult(held, "unsubmitted", RefundSucceeded)
				require.NoError(t, err)
				declined, err := RespondPancakeRefund(buyer.Id, o.TradeNo, r.Reference, "reject", "  keep credit  ")
				require.NoError(t, err)
				assert.Equal(t, RefundRejected, declined.Refund.State)
				assert.Equal(t, buyer.Id, declined.Refund.Reviewer)
				assert.Equal(t, "keep credit", declined.Refund.Rejection)
				assert.Zero(t, declined.Refund.SubmittedAt)
				_, err = RespondPancakeRefund(buyer.Id, o.TradeNo, r.Reference, "approve", "")
				require.ErrorIs(t, err, ErrRefundChanged)
				assert.Equal(t, BalanceBuckets{Topup: 70, Gift: 20}, loadBalance(t, buyer.Id))
			})
			t.Run("wallet shows only the owner's oldest pending confirmation", func(t *testing.T) {
				buyer := createBalanceTestUser(t, "cash", BalanceBuckets{})
				admin := buyer.Id + 1
				first := paidPancakeOrder(t, buyer.Id, "await-first")
				second := paidPancakeOrder(t, buyer.Id, "await-second")
				require.NoError(t, AttachAdminRefundOffers(admin, []*TopUp{first, second}))
				for _, order := range []*TopUp{second, first} {
					_, err := IssuePancakeRefund(admin, order, RefundAdminRequest, "check", *order.RefundOffer)
					require.NoError(t, err)
				}
				// Order by the request, not the purchase, even outside the history window.
				require.NoError(t, db.Model(second).Updates(map[string]any{
					"create_time": common.GetTimestamp() - 35*86400, "refund_requested_at": common.GetTimestamp() - 31*86400,
				}).Error)
				other, err := PendingPancakeConfirmation(admin)
				require.NoError(t, err)
				assert.Nil(t, other)
				for _, want := range []*TopUp{second, first} {
					pending, err := PendingPancakeConfirmation(buyer.Id)
					require.NoError(t, err)
					require.NotNil(t, pending)
					require.Equal(t, want.TradeNo, pending.TradeNo)
					_, err = RespondPancakeRefund(buyer.Id, pending.TradeNo, pending.Refund.Reference, "reject", "keep")
					require.NoError(t, err)
				}
				empty, err := PendingPancakeConfirmation(buyer.Id)
				require.NoError(t, err)
				assert.Nil(t, empty)
				assert.Equal(t, 200, loadBalance(t, buyer.Id).Topup)
			})
			t.Run("competing staff requests and owner decisions each have one winner", func(t *testing.T) {
				buyer := createBalanceTestUser(t, "cash", BalanceBuckets{})
				o := paidPancakeOrder(t, buyer.Id, "admin-request-race")
				require.NoError(t, AttachAdminRefundOffers(buyer.Id+1, []*TopUp{o}))
				start := make(chan struct{})
				var wg sync.WaitGroup
				var first, second error
				wg.Go(func() {
					<-start
					_, first = IssuePancakeRefund(buyer.Id+1, o, RefundAdminRequest, "ask", *o.RefundOffer)
				})
				wg.Go(func() {
					<-start
					_, second = IssuePancakeRefund(buyer.Id+2, o, RefundAdminRequest, "ask", *o.RefundOffer)
				})
				close(start)
				wg.Wait()
				if first == nil {
					require.ErrorIs(t, second, ErrRefundChanged)
				} else {
					require.ErrorIs(t, first, ErrRefundChanged)
					require.NoError(t, second)
				}
				ref := GetTopUpByTradeNo(o.TradeNo).Refund.Reference
				_, err := IssuePancakeRefund(buyer.Id+1, o, RefundAdminForce, "force", *o.RefundOffer)
				require.ErrorIs(t, err, ErrRefundChanged)
				start = make(chan struct{})
				wg.Go(func() { <-start; _, first = RespondPancakeRefund(buyer.Id, o.TradeNo, ref, "approve", "") })
				wg.Go(func() { <-start; _, second = RespondPancakeRefund(buyer.Id, o.TradeNo, ref, "reject", "no") })
				close(start)
				wg.Wait()
				result := GetTopUpByTradeNo(o.TradeNo).Refund
				if first == nil {
					require.ErrorIs(t, second, ErrRefundChanged)
					assert.Equal(t, RefundProcessing, result.State)
					assert.NotZero(t, result.SubmittedAt)
					assert.Zero(t, loadBalance(t, buyer.Id).Topup)
				} else {
					require.ErrorIs(t, first, ErrRefundChanged)
					require.NoError(t, second)
					assert.Equal(t, RefundRejected, result.State)
					assert.Equal(t, 100, loadBalance(t, buyer.Id).Topup)
				}
			})
			t.Run("customer and admin cannot issue twice", func(t *testing.T) {
				buyer := createBalanceTestUser(t, "cash", BalanceBuckets{})
				order := paidPancakeOrder(t, buyer.Id, "admin-race")
				adminID := buyer.Id + 1
				require.NoError(t, AttachRefundOffers(buyer.Id, []*TopUp{order}))
				self := *order.RefundOffer
				require.NoError(t, AttachAdminRefundOffers(adminID, []*TopUp{order}))
				start := make(chan struct{})
				var wg sync.WaitGroup
				var userErr, adminErr error
				wg.Go(func() { <-start; _, userErr = RequestPancakeRefund(buyer.Id, order.TradeNo, "", self) })
				wg.Go(func() {
					<-start
					_, adminErr = IssuePancakeRefund(adminID, order, RefundAdminForce, "refund", *order.RefundOffer)
				})
				close(start)
				wg.Wait()
				if userErr == nil {
					require.ErrorIs(t, adminErr, ErrRefundChanged)
				} else {
					require.ErrorIs(t, userErr, ErrRefundChanged)
					require.NoError(t, adminErr)
				}
				assert.Equal(t, RefundProcessing, GetTopUpByTradeNo(order.TradeNo).Refund.State)
				assert.Zero(t, loadBalance(t, buyer.Id).Topup)
			})
			t.Run("the server rechecks the time window after preview", func(t *testing.T) {
				wallet := createBalanceTestUser(t, "cash", BalanceBuckets{})
				o := paidPancakeOrder(t, wallet.Id, "late")
				require.NoError(t, AttachRefundOffers(wallet.Id, []*TopUp{o}))
				self := *o.RefundOffer
				require.NoError(t, db.Model(o).Update("complete_time", common.GetTimestamp()-4*86400).Error)
				_, err := RequestPancakeRefund(wallet.Id, o.TradeNo, "", self)
				require.ErrorIs(t, err, ErrRefundChanged)
				require.NoError(t, AttachRefundOffers(wallet.Id, []*TopUp{o}))
				require.Equal(t, RefundReview, o.RefundOffer.Mode)
				review := *o.RefundOffer
				require.NoError(t, AttachAdminRefundOffers(wallet.Id+1, []*TopUp{o}))
				require.NoError(t, db.Model(o).Update("complete_time", common.GetTimestamp()-15*86400).Error)
				for _, mode := range []string{RefundAdminForce, RefundAdminRequest} {
					_, err = IssuePancakeRefund(wallet.Id+1, o, mode, "refund", *o.RefundOffer)
					require.ErrorIs(t, err, ErrRefundChanged)
				}
				require.NoError(t, AttachAdminRefundOffers(wallet.Id+1, []*TopUp{o}))
				assert.Nil(t, o.RefundOffer)
				_, err = RequestPancakeRefund(wallet.Id, o.TradeNo, "reason", review)
				require.ErrorIs(t, err, ErrRefundChanged)
				require.NoError(t, AttachRefundOffers(wallet.Id, []*TopUp{o}))
				assert.Equal(t, "expired", o.RefundOffer.Mode)
				assert.Equal(t, 100, loadBalance(t, wallet.Id).Topup)
			})
			t.Run("only one administrator can decide a pending refund", func(t *testing.T) {
				wallet := createBalanceTestUser(t, "cash", BalanceBuckets{})
				o := paidPancakeOrder(t, wallet.Id, "concurrent-review")
				require.NoError(t, db.Model(o).Update("complete_time", common.GetTimestamp()-4*86400).Error)
				require.NoError(t, AttachRefundOffers(wallet.Id, []*TopUp{o}))
				request, err := RequestPancakeRefund(wallet.Id, o.TradeNo, "no longer required", *o.RefundOffer)
				require.NoError(t, err)
				start := make(chan struct{})
				var wg sync.WaitGroup
				var approvedErr, rejectedErr error
				wg.Go(func() {
					<-start
					_, approvedErr = ReviewPancakeRefund(wallet.Id+1, request, request.Refund.Reference, "approve", "")
				})
				wg.Go(func() {
					<-start
					_, rejectedErr = ReviewPancakeRefund(wallet.Id+2, request, request.Refund.Reference, "reject", "checked")
				})
				close(start)
				wg.Wait()
				result := GetTopUpByTradeNo(o.TradeNo).Refund
				if approvedErr == nil {
					assert.ErrorIs(t, rejectedErr, ErrRefundChanged)
					assert.Equal(t, RefundProcessing, result.State)
					assert.Equal(t, wallet.Id+1, result.Reviewer)
					assert.Zero(t, loadBalance(t, wallet.Id).Topup)
				} else {
					assert.ErrorIs(t, approvedErr, ErrRefundChanged)
					require.NoError(t, rejectedErr)
					assert.Equal(t, RefundRejected, result.State)
					assert.Equal(t, wallet.Id+2, result.Reviewer)
					assert.Equal(t, 100, loadBalance(t, wallet.Id).Topup)
				}
			})
			t.Run("reversed reservation preserves FIFO gaps", func(t *testing.T) {
				wallet := createBalanceTestUser(t, "cash", BalanceBuckets{Topup: 50})
				first := paidPancakeOrder(t, wallet.Id, "gap-one")
				require.NoError(t, CreditUserBalance(wallet.Id, common.BalanceBucketTopup, 25))
				second := paidPancakeOrder(t, wallet.Id, "gap-two")
				debit, err := ReserveUserBalance(wallet.Id, "cash", 180)
				require.NoError(t, err)
				require.NoError(t, RefundUserBalance(wallet.Id, debit))
				_, err = ReserveUserBalance(wallet.Id, "cash", 170)
				require.NoError(t, err)
				require.NoError(t, AttachRefundOffers(wallet.Id, []*TopUp{first, second}))
				assert.Equal(t, "empty", first.RefundOffer.Mode)
				assert.Equal(t, 100, second.RefundOffer.Quota)
			})
			t.Run("spending and refund cannot reserve the same credit", func(t *testing.T) {
				wallet := createBalanceTestUser(t, "cash", BalanceBuckets{})
				order := paidPancakeOrder(t, wallet.Id, "reserve")
				require.NoError(t, AttachRefundOffers(wallet.Id, []*TopUp{order}))
				start := make(chan struct{})
				var wg sync.WaitGroup
				var refundErr, spendErr, duplicateErr error
				wg.Go(func() { <-start; _, refundErr = RequestPancakeRefund(wallet.Id, order.TradeNo, "", *order.RefundOffer) })
				wg.Go(func() {
					<-start
					_, duplicateErr = RequestPancakeRefund(wallet.Id, order.TradeNo, "", *order.RefundOffer)
				})
				wg.Go(func() { <-start; _, spendErr = ReserveUserBalance(wallet.Id, "cash", 100) })
				close(start)
				wg.Wait()
				if spendErr == nil {
					assert.ErrorIs(t, refundErr, ErrRefundChanged)
					assert.ErrorIs(t, duplicateErr, ErrRefundChanged)
					assert.Empty(t, GetTopUpByTradeNo(order.TradeNo).Refund.State)
				} else {
					require.ErrorIs(t, spendErr, ErrInsufficientGroupBalance)
					if refundErr == nil {
						assert.ErrorIs(t, duplicateErr, ErrRefundChanged)
					} else {
						assert.ErrorIs(t, refundErr, ErrRefundChanged)
						assert.NoError(t, duplicateErr)
					}
					assert.Equal(t, RefundProcessing, GetTopUpByTradeNo(order.TradeNo).Refund.State)
				}
				assert.Zero(t, loadBalance(t, wallet.Id).Total())
			})
		})
	}
}
