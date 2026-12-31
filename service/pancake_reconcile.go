package service

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting"
	"github.com/shopspring/decimal"
	pancake "github.com/waffo-com/waffo-pancake-sdk-go"
)

// Query the merchant's payment records: order.completed alone doesn't include
// the buyer-local currency. Failed attempts are not successful payments.
const pancakePaymentQuery = `query Reconcile($external: String!) {
 payments(filter: {orderMerchantExternalId: {eq: $external}}, limit: 100) {
 id orderId orderMerchantExternalId status refundStatus
 amount { amount currency display }
 snapshotAmountDetails { currency subtotal listTotal discountAmount taxAmount total }
 pspAmountDetails { amount currency settlementCurrency settlementAmount }
 }
}`

type pancakePayment struct {
	ID, OrderID, OrderMerchantExternalID, Status, RefundStatus string
	Amount                                                     struct{ Amount, Currency, Display string }
	SnapshotAmountDetails                                      struct{ Currency, Subtotal, ListTotal, DiscountAmount, TaxAmount, Total string }
	PSPAmountDetails                                           struct{ Amount, Currency, SettlementCurrency, SettlementAmount string } `json:"pspAmountDetails"`
}

var moneyPattern = regexp.MustCompile(`^[0-9]{1,18}([.][0-9]{1,12})?$`)

func paymentDecimal(s, code string) (decimal.Decimal, bool) {
	if !moneyPattern.MatchString(s) {
		return decimal.Zero, false
	}
	d, err := decimal.NewFromString(s)
	return d, err == nil && d.Equal(d.Round(setting.WaffoPancakeCurrencyScale(code)))
}

// Only the order currency can establish whether the quoted price was paid.
// Do not compare a buyer's local FX amount directly to the anchor face value.
func verifyPancakePayment(q PancakeQuote, trade, orderID, paymentID string, rows []pancakePayment) (*model.VerifiedPancakePayment, error) {
	mismatch := errors.New("payment reconciliation failed")
	var paid *pancakePayment
	for i := range rows {
		row := &rows[i]
		if row.OrderMerchantExternalID != trade || !strings.EqualFold(row.Status, "succeeded") {
			continue
		}
		if paid != nil {
			return nil, mismatch
		}
		paid = row
	}
	if paid == nil || paid.ID == "" || paid.OrderID == "" || (orderID != "" && paid.OrderID != orderID) || (paymentID != "" && paid.ID != paymentID) {
		return nil, mismatch
	}
	s, d := paid.SnapshotAmountDetails, paid.PSPAmountDetails
	if s.Currency != q.Currency || paid.Amount.Currency != q.Currency || d.Currency != q.Currency {
		return nil, mismatch
	}
	price, ok := paymentDecimal(q.Price, q.Currency)
	if !ok || !price.IsPositive() {
		return nil, mismatch
	}
	total, ok := paymentDecimal(s.Total, q.Currency)
	if !ok || !total.IsPositive() {
		return nil, mismatch
	}
	tax, ok := paymentDecimal(s.TaxAmount, q.Currency)
	if !ok {
		return nil, mismatch
	}
	subtotal, ok := paymentDecimal(s.Subtotal, q.Currency)
	if !ok || !subtotal.Add(tax).Equal(total) || (!price.Equal(subtotal) && !price.Equal(total)) {
		return nil, mismatch
	}
	// Money.amount is an integer string in minor units. Both Money.display
	// and the PSP charge use major units. Check all against the snapshot.
	if paid.Amount.Amount != total.Shift(setting.WaffoPancakeCurrencyScale(q.Currency)).StringFixed(0) {
		return nil, mismatch
	}
	for _, v := range []string{s.ListTotal, paid.Amount.Display, d.Amount} {
		n, ok := paymentDecimal(v, q.Currency)
		if !ok || !n.Equal(total) {
			return nil, mismatch
		}
	}
	if s.DiscountAmount != "" {
		discount, valid := paymentDecimal(s.DiscountAmount, q.Currency)
		if !valid || !discount.IsZero() {
			return nil, mismatch
		}
	}
	// The PSP object has no refunded amount. Require an explicit unrefunded payment.
	if !strings.EqualFold(paid.RefundStatus, "none") && !strings.EqualFold(paid.RefundStatus, "not_refunded") {
		return nil, mismatch
	}
	if d.SettlementCurrency != "" || d.SettlementAmount != "" {
		if setting.ValidateWaffoPancakeCurrency(d.SettlementCurrency) != nil {
			return nil, mismatch
		}
		local, ok := paymentDecimal(d.SettlementAmount, d.SettlementCurrency)
		if !ok || !local.IsPositive() || (d.SettlementCurrency == q.Currency && !local.Equal(total)) {
			return nil, mismatch
		}
	}
	return &model.VerifiedPancakePayment{ID: paid.ID, OrderID: paid.OrderID, Currency: q.Currency, Amount: q.Price, PaidAmount: paid.Amount.Display, SettlementCurrency: d.SettlementCurrency, SettlementAmount: d.SettlementAmount}, nil
}

// Query before both settlement and refund so the two paths use the same merchant data.
func queryPancakePayments(ctx context.Context, client *pancake.Client, trade string) ([]pancakePayment, error) {
	result, err := pancake.GraphQLQuery[struct {
		Payments []pancakePayment `json:"payments"`
	}](ctx, client, pancake.GraphQLParams{Query: pancakePaymentQuery, Variables: map[string]any{"external": trade}})
	if err != nil || result == nil || len(result.Errors) > 0 || len(result.Data.Payments) >= 100 {
		return nil, errors.New("payment reconciliation failed")
	}
	return result.Data.Payments, nil
}

// ReconcilePancakeTopUp is shared by the webhook and manual retry. Network
// failures leave the order pending. Only fulfillment holds a database lock.
func ReconcilePancakeTopUp(ctx context.Context, trade string, event *WaffoPancakeWebhookData) error {
	order := model.GetTopUpByTradeNo(trade)
	if order == nil || order.PaymentProvider != model.PaymentProviderWaffoPancake {
		return model.ErrTopUpNotFound
	}
	if order.Status == common.TopUpStatusSuccess {
		return nil
	}
	var q PancakeQuote
	if order.Status != common.TopUpStatusPending || common.UnmarshalJsonStr(order.PricingSnapshot, &q) != nil || q.Store == "" || q.Store != setting.WaffoPancakeStoreID || q.User != order.UserId || q.Currency != order.Currency || trade != model.PancakeMCTradePrefix+q.ID {
		return model.ErrInvalidTopUpQuota
	}
	failed := common.NewMessage("Payment could not be verified. The order remains pending.")
	client, err := newWaffoPancakeClient()
	if err != nil {
		return failed
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	rows, err := queryPancakePayments(ctx, client, trade)
	if err != nil {
		return failed
	}
	var orderID, paymentID string
	if event != nil {
		orderID, paymentID = event.OrderID, event.PaymentID
	}
	verified, err := verifyPancakePayment(q, trade, orderID, paymentID, rows)
	if err != nil {
		return failed
	}
	if event != nil {
		verified.Mode = event.Mode
		// order.completed may report the item price or a tax-inclusive total.
		reported, valid := paymentDecimal(event.Amount, q.Currency)
		total, _ := paymentDecimal(verified.PaidAmount, q.Currency)
		item, _ := paymentDecimal(q.Price, q.Currency)
		if !valid || event.Currency != q.Currency || event.OrderID == "" || (!reported.Equal(total) && !reported.Equal(item)) {
			return failed
		}
	}
	verified.Store = q.Store
	return model.CompletePancakePayment(trade, verified)
}

// CompletePancakeWebhookPayment preserves the regular checkout's signed
// settlement path. A partial payload may be enriched from a single, matching
// payment. If that lookup fails, keep the credit but do not guess a refund.
func CompletePancakeWebhookPayment(ctx context.Context, trade string, event *WaffoPancakeWebhookData) error {
	p := &model.VerifiedPancakePayment{ID: event.PaymentID, OrderID: event.OrderID, Currency: event.Currency,
		PaidAmount: event.Amount, Mode: event.Mode, Store: event.StoreID}
	value, valid := paymentDecimal(p.PaidAmount, p.Currency)
	if p.ID != "" && p.OrderID != "" && valid && value.IsPositive() {
		return model.CompletePancakePayment(trade, p)
	}
	order := model.GetTopUpByTradeNo(trade)
	if order == nil || order.PaymentProvider != model.PaymentProviderWaffoPancake {
		return model.ErrTopUpNotFound
	}
	if order.Status == common.TopUpStatusSuccess {
		return nil
	}
	client, err := newWaffoPancakeClient()
	if err == nil {
		ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		rows, err := queryPancakePayments(ctx, client, trade)
		if err == nil {
			q := PancakeQuote{Currency: order.Currency, Price: setting.FormatWaffoPancakeAmount(decimal.NewFromFloat(order.Money), order.Currency)}
			paid, err := verifyPancakePayment(q, trade, event.OrderID, event.PaymentID, rows)
			if err == nil && (event.Amount == "" || samePancakeMoney(event.Amount, paid.PaidAmount, order.Currency)) {
				paid.Mode, paid.Store = event.Mode, event.StoreID
				return model.CompletePancakePayment(trade, paid)
			}
		}
	}
	p.PaidAmount = ""
	return model.CompletePancakePayment(trade, p)
}
