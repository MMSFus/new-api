package service

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting"
	"github.com/golang-jwt/jwt/v5"
	pancake "github.com/waffo-com/waffo-pancake-sdk-go"
	"gorm.io/gorm"
)

const refundTicketPath = "/v1/actions/refund-ticket/create-ticket"

var refundUnconfirmed = common.NewMessage("Refund not confirmed. The credit remains on hold.")

// The SDK only exposes CreateRefundTicket on a buyer session. The merchant
// endpoint auto-approves a ticket, so our own 3/14-day review policy applies.
// Sign exactly the bytes we send, per docs.waffo.ai/api-reference/authentication.
func pancakeRefundRequest(ctx context.Context, o *model.TopUp) (*http.Request, error) {
	raw := strings.TrimSpace(strings.ReplaceAll(setting.WaffoPancakePrivateKey, `\n`, "\n"))
	// Match checkout's PEM and bare PKCS#8 inputs, including single-line keys.
	for _, kind := range []string{"PRIVATE KEY", "RSA PRIVATE KEY"} {
		header, footer := "-----BEGIN "+kind+"-----", "-----END "+kind+"-----"
		if strings.HasPrefix(raw, header) && strings.HasSuffix(raw, footer) {
			raw = header + "\n" + strings.Join(strings.Fields(raw[len(header):len(raw)-len(footer)]), "") + "\n" + footer
			break
		}
	}
	if !strings.HasPrefix(raw, "-----BEGIN") {
		raw = "-----BEGIN PRIVATE KEY-----\n" + strings.Join(strings.Fields(raw), "") + "\n-----END PRIVATE KEY-----"
	}
	key, err := jwt.ParseRSAPrivateKeyFromPEM([]byte(raw))
	if err != nil {
		return nil, err
	}
	// Free-text customer and rejection reasons stay in the site database.
	body, err := common.Marshal(pancake.CreateRefundTicketParams{
		PaymentID: o.ProviderPaymentID, Reason: "Unused wallet credit",
		RequestedAmount:                pancake.RequestedAmount{Amount: o.Refund.Amount, Currency: o.Currency},
		RefundTicketMerchantExternalID: &o.Refund.Reference,
	})
	if err != nil {
		return nil, err
	}
	base := waffoPancakeBaseURL
	if base == "" {
		base = pancake.DefaultBaseURL
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+refundTicketPath, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	timestamp := strconv.FormatInt(time.Now().Unix(), 10)
	digest := sha256.Sum256(body)
	canonical := strings.Join([]string{http.MethodPost, refundTicketPath, timestamp, base64.StdEncoding.EncodeToString(digest[:])}, "\n")
	signature, err := jwt.SigningMethodRS256.Sign(canonical, key)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Merchant-Id", setting.WaffoPancakeMerchantID)
	req.Header.Set("X-Timestamp", timestamp)
	req.Header.Set("X-Signature", base64.StdEncoding.EncodeToString(signature))
	req.Header.Set("X-Idempotency-Key", o.Refund.Reference)
	return req, nil
}

func samePancakeMoney(a, b, currency string) bool {
	x, xok := paymentDecimal(a, currency)
	y, yok := paymentDecimal(b, currency)
	return xok && yok && x.IsPositive() && x.Equal(y)
}

// SubmitPancakeRefund runs after commit. We never release funds on a timeout,
// malformed success, duplicate or ambiguous provider error. The webhook and
// admin reconciliation both finish the same durable reservation.
func SubmitPancakeRefund(ctx context.Context, o *model.TopUp) (*model.TopUp, error) {
	return dispatchPancakeRefund(ctx, o, false)
}

// Only an explicit first-attempt rejection proves there is no refund in flight.
// When recovering a lost response, a new HTTP error says nothing about the first attempt.
func dispatchPancakeRefund(ctx context.Context, o *model.TopUp, retry bool) (*model.TopUp, error) {
	if o.PaymentProvider != model.PaymentProviderWaffoPancake || o.Refund.State != model.RefundProcessing ||
		o.Refund.Reference == "" || o.Refund.TicketID != "" {
		return nil, model.ErrRefundChanged
	}
	req, err := pancakeRefundRequest(ctx, o)
	if err != nil || o.PancakeStore != setting.WaffoPancakeStoreID || o.PancakeStore == "" ||
		o.ProviderPaymentID == "" || setting.WaffoPancakeMerchantID == "" {
		if retry {
			return nil, refundUnconfirmed
		}
		return model.RecordPancakeRefundResult(o, "", model.RefundFailed)
	}
	client := &http.Client{Timeout: 12 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		return nil, refundUnconfirmed
	}
	defer resp.Body.Close()
	var envelope struct {
		Data   pancake.RefundTicketResult
		Errors []pancake.Notice
	}
	if common.DecodeJson(io.LimitReader(resp.Body, 1<<20), &envelope) != nil {
		return nil, refundUnconfirmed
	}
	if resp.StatusCode != http.StatusOK || len(envelope.Errors) != 0 {
		// Existing tickets and records can also return 409. Never treat
		// those as proof that the buyer has not already been refunded.
		if !retry && len(envelope.Errors) > 0 && refundRequestRejected(resp.StatusCode, envelope.Errors[0].Message) {
			return model.RecordPancakeRefundResult(o, "", model.RefundFailed)
		}
		return nil, refundUnconfirmed
	}
	return recordPancakeTicket(o, envelope.Data.Ticket)
}

// Treat only documented pre-execution rejections as safe to release.
func refundRequestRejected(status int, message string) bool {
	switch status {
	case http.StatusBadRequest, http.StatusUnauthorized, http.StatusForbidden, http.StatusNotFound:
		return true
	case http.StatusConflict:
		for _, prefix := range []string{
			"Payment is not yet fully processed by PSP", "Requested amount must be greater than 0",
			"Requested amount exceeds payment amount", "Currency mismatch:",
			"Insufficient available balance for refund", "Store owner merchant not found",
		} {
			if strings.HasPrefix(message, prefix) {
				return true
			}
		}
	}
	return false
}

// A ticket confirms submission. Only an executed record or a validated
// refund webhook confirms that the buyer received the requested amount.
func recordPancakeTicket(o *model.TopUp, t pancake.RefundTicket) (*model.TopUp, error) {
	if t.ID == "" || t.SubjectID != o.ProviderPaymentID || t.RefundTicketMerchantExternalID == nil ||
		*t.RefundTicketMerchantExternalID != o.Refund.Reference || t.Status == "" {
		return nil, refundUnconfirmed
	}
	if t.VersionData != nil && t.VersionData.RequestedAmount != nil {
		a := t.VersionData.RequestedAmount
		if a.Currency != o.Currency || !samePancakeMoney(a.Amount, o.Refund.Amount, o.Currency) {
			return nil, refundUnconfirmed
		}
	}
	state := model.RefundProcessing
	switch t.Status {
	case "failed", "rejected", "cancelled":
		state = model.RefundFailed
	}
	return model.RecordPancakeRefundResult(o, t.ID, state)
}

// HandlePancakeRefundEvent is called only after signature, store and URL mode
// validation. Ignore unrelated refunds and callbacks for previous attempts.
func HandlePancakeRefundEvent(event *WaffoPancakeWebhookEvent) error {
	d := event.Data
	if d.RefundReference == "" || d.OrderMerchantExternalID == "" {
		return nil
	}
	var o model.TopUp
	err := model.DB.Where("trade_no = ? AND payment_provider = ? AND refund_reference = ?", d.OrderMerchantExternalID, model.PaymentProviderWaffoPancake, d.RefundReference).Take(&o).Error
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil
		}
		return err
	}
	if o.Refund.State != model.RefundProcessing {
		return nil
	}
	if o.TradeNo != d.OrderMerchantExternalID || o.Refund.Reference != d.RefundReference ||
		o.PancakeStore != event.StoreID || (o.PancakeMode != "" && o.PancakeMode != event.Mode) ||
		o.ProviderOrderID != d.OrderID || o.ProviderPaymentID != d.PaymentID || o.Currency != d.Currency ||
		!samePancakeMoney(o.Refund.Amount, d.Amount, o.Currency) ||
		(d.MerchantProvidedBuyerIdentity != "" && d.MerchantProvidedBuyerIdentity != WaffoPancakeBuyerIdentityFromUserID(o.UserId)) {
		return refundUnconfirmed
	}
	state := strings.TrimPrefix(event.EventType, "refund.")
	if (state != model.RefundSucceeded && state != model.RefundFailed) || d.RefundStatus != state {
		return refundUnconfirmed
	}
	_, err = model.RecordPancakeRefundResult(&o, "", state)
	return err
}

// Query executed refunds by the merchant's unique ticket reference. Missing
// results are not proof of failure: a ticket can still be in flight.
const pancakeRefundQuery = `query WalletRefund($ref: String!, $payment: String!) {
 refundTickets(filter: {subjectId: {eq: $payment}, refundTicketMerchantExternalId: {eq: $ref}}, limit: 2) {
  id status refundTicketMerchantExternalId
  versionData { requestedAmount { amount currency } }
 }
 refunds(filter: {refundTicketMerchantExternalId: {eq: $ref}}, limit: 2) {
  paymentId ticketId status orderMerchantExternalId refundTicketMerchantExternalId
  pspAmountDetails { amount currency }
 }
}`

type pancakeRefundRecord struct {
	PaymentID, TicketID, Status, OrderMerchantExternalID, RefundTicketMerchantExternalID string
	PSPAmountDetails                                                                     struct{ Amount, Currency string }
}

// SyncPancakeRefund reconciles a committed reservation against both the
// channel's executed refunds and any outstanding ticket for this payment.
func SyncPancakeRefund(ctx context.Context, o *model.TopUp) (*model.TopUp, error) {
	r := o.Refund
	if o.PaymentProvider != model.PaymentProviderWaffoPancake || o.PancakeStore == "" ||
		o.PancakeStore != setting.WaffoPancakeStoreID || r.State != model.RefundProcessing || r.Reference == "" {
		return nil, model.ErrRefundChanged
	}
	client, err := newWaffoPancakeClient()
	if err != nil {
		return nil, refundUnconfirmed
	}
	result, err := pancake.GraphQLQuery[struct {
		Refunds       []pancakeRefundRecord
		RefundTickets []pancake.RefundTicket
	}](ctx, client, pancake.GraphQLParams{Query: pancakeRefundQuery, Variables: map[string]any{"ref": r.Reference, "payment": o.ProviderPaymentID}})
	if err != nil || result == nil || len(result.Errors) > 0 || result.Data.Refunds == nil ||
		len(result.Data.Refunds) > 1 || len(result.Data.RefundTickets) > 1 {
		return nil, refundUnconfirmed
	}
	if len(result.Data.Refunds) == 1 {
		row := result.Data.Refunds[0]
		if row.OrderMerchantExternalID != o.TradeNo || row.PaymentID != o.ProviderPaymentID ||
			row.RefundTicketMerchantExternalID != r.Reference || row.TicketID == "" ||
			row.PSPAmountDetails.Currency != o.Currency || !samePancakeMoney(row.PSPAmountDetails.Amount, r.Amount, o.Currency) ||
			(row.Status != model.RefundSucceeded && row.Status != model.RefundFailed) {
			return nil, refundUnconfirmed
		}
		return model.RecordPancakeRefundResult(o, row.TicketID, row.Status)
	}
	if len(result.Data.RefundTickets) == 1 {
		t := result.Data.RefundTickets[0]
		// The query scopes tickets by both subjectId and our reference.
		t.SubjectID = o.ProviderPaymentID
		return recordPancakeTicket(o, t)
	}
	// No evidence of dispatch (e.g. interruption after the local commit).
	// Replay with exactly the same key and body only inside the 24h cache.
	age := common.GetTimestamp() - r.SubmittedAt
	if result.Data.RefundTickets == nil || r.TicketID != "" || age < 60 || age >= 23*3600 {
		return nil, refundUnconfirmed
	}
	current := model.GetTopUpByTradeNo(o.TradeNo)
	if current == nil || current.Refund != r {
		return nil, model.ErrRefundChanged
	}
	return dispatchPancakeRefund(ctx, current, true)
}
