package service

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/glebarez/sqlite"
	"github.com/shopspring/decimal"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

const (
	testPancakeMerchantID = "MER_AbCdEfGhIjKlMnOpQrStUv"
	testPancakeStoreID    = "STO_AbCdEfGhIjKlMnOpQrStUv"
	testPancakeTopUpID    = "PROD_TopUpAAAAAAAAAAAAAAAAA"
	testPancakePlanID     = "PROD_PlanBBBBBBBBBBBBBBBBBB"
)

// fakePancakeAPI records every SDK call by path and answers with canned
// envelopes. graphql is the raw `data` of the price query.
type fakePancakeAPI struct {
	mu        sync.Mutex
	bodies    map[string][]map[string]any
	graphql   string
	failPaths map[string]bool
	refund    func(http.ResponseWriter)
}

func (f *fakePancakeAPI) calls(path string) []map[string]any {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.bodies[path]
}

func newFakePancakeAPI(t *testing.T, graphql string) *fakePancakeAPI {
	t.Helper()
	f := &fakePancakeAPI{bodies: map[string][]map[string]any{}, graphql: graphql, failPaths: map[string]bool{}}
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var body map[string]any
		_ = common.Unmarshal(raw, &body)
		f.mu.Lock()
		f.bodies[r.URL.Path] = append(f.bodies[r.URL.Path], body)
		fail := f.failPaths[r.URL.Path]
		graphql, refund := f.graphql, f.refund
		f.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if fail && r.URL.Path == "/v1/graphql" {
			// GraphQL may return partial data alongside errors with HTTP 200.
			_, _ = io.WriteString(w, `{"errors":[{"message":"payment query failed"}],"data":`+graphql+`}`)
			return
		}
		if fail {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, `{"errors":[{"message":"rejected by test"}]}`)
			return
		}
		switch r.URL.Path {
		case "/v1/actions/refund-ticket/create-ticket":
			assert.Equal(t, testPancakeMerchantID, r.Header.Get("X-Merchant-Id"))
			assert.Equal(t, body["refundTicketMerchantExternalId"], r.Header.Get("X-Idempotency-Key"))
			assert.NotEmpty(t, r.Header.Get("X-Timestamp"))
			digest := sha256.Sum256(raw)
			canonical := "POST\n" + r.URL.Path + "\n" + r.Header.Get("X-Timestamp") + "\n" + base64.StdEncoding.EncodeToString(digest[:])
			signed := sha256.Sum256([]byte(canonical))
			signature, err := base64.StdEncoding.DecodeString(r.Header.Get("X-Signature"))
			assert.NoError(t, err)
			assert.NoError(t, rsa.VerifyPKCS1v15(&key.PublicKey, crypto.SHA256, signed[:], signature))
			if refund != nil {
				refund(w)
				return
			}
			http.Error(w, "unexpected refund", http.StatusBadRequest)
		case "/v1/graphql":
			_, _ = io.WriteString(w, `{"data":`+graphql+`}`)
		case "/v1/actions/auth/issue-session-token":
			_, _ = io.WriteString(w, `{"data":{"token":"tok","expiresAt":"z"}}`)
		case "/v1/actions/checkout/create-session":
			_, _ = io.WriteString(w, `{"data":{"sessionId":"cs_1","checkoutUrl":"https://pay.example/cs_1","expiresAt":"z"}}`)
		default:
			_, _ = io.WriteString(w, `{"data":{"product":{"id":"`+testPancakeTopUpID+`","prices":{},"media":[],"metadata":{},"status":"active"}}}`)
		}
	}))
	t.Cleanup(srv.Close)

	der, err := x509.MarshalPKCS8PrivateKey(key)
	require.NoError(t, err)

	prev := struct {
		baseURL, merchant, key, store, product, currency string
	}{waffoPancakeBaseURL, setting.WaffoPancakeMerchantID, setting.WaffoPancakePrivateKey, setting.WaffoPancakeStoreID, setting.WaffoPancakeProductID, setting.WaffoPancakeCurrency}
	t.Cleanup(func() {
		waffoPancakeBaseURL = prev.baseURL
		setting.WaffoPancakeMerchantID = prev.merchant
		setting.WaffoPancakePrivateKey = prev.key
		setting.WaffoPancakeStoreID = prev.store
		setting.WaffoPancakeProductID = prev.product
		setting.WaffoPancakeCurrency = prev.currency
	})
	waffoPancakeBaseURL = srv.URL
	setting.WaffoPancakeMerchantID = testPancakeMerchantID
	setting.WaffoPancakePrivateKey = string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))
	setting.WaffoPancakeStoreID = testPancakeStoreID
	setting.WaffoPancakeProductID = testPancakeTopUpID
	setting.WaffoPancakeCurrency = "USD"
	return f
}

// setupPancakeSaveDB provides the option table and plan table SaveWaffoPancakeConfig touches.
func setupPancakeSaveDB(t *testing.T, plans ...model.SubscriptionPlan) {
	t.Helper()
	prevDB, prevMap := model.DB, common.OptionMap
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	require.NoError(t, db.AutoMigrate(&model.Option{}, &model.SubscriptionPlan{}))
	for i := range plans {
		require.NoError(t, db.Create(&plans[i]).Error)
	}
	model.DB = db
	common.OptionMap = map[string]string{}
	t.Cleanup(func() {
		model.DB = prevDB
		common.OptionMap = prevMap
		_ = sqlDB.Close()
	})
}

func savedOption(t *testing.T, key string) string {
	t.Helper()
	var option model.Option
	if err := model.DB.Where("key = ?", key).First(&option).Error; err != nil {
		return ""
	}
	return option.Value
}

func TestValidateWaffoPancakeCurrency(t *testing.T) {
	cases := []struct {
		code  string
		valid bool
	}{
		{"USD", true},
		{"JPY", true},
		{"BHD", true},
		{"usd", false},
		{"XXX", false},
		{"ABC", false},
		{"US", false},
		{"USDT", false},
		{"", false},
	}
	for _, tc := range cases {
		t.Run(tc.code, func(t *testing.T) {
			err := setting.ValidateWaffoPancakeCurrency(tc.code)
			if tc.valid {
				assert.NoError(t, err)
			} else {
				assert.Error(t, err)
			}
		})
	}
}

func TestFormatWaffoPancakeAmountUsesCurrencyMinorUnits(t *testing.T) {
	cases := []struct {
		currency  string
		amount    string
		formatted string
		minCharge string
	}{
		{"USD", "29.999", "30.00", "0.01"},
		{"USD", "9.9", "9.90", "0.01"},
		{"JPY", "1234.5", "1235", "1"},
		{"JPY", "1000", "1000", "1"},
		{"KRW", "0.4", "0", "1"},
		{"BHD", "1.2345", "1.235", "0.001"},
	}
	for _, tc := range cases {
		t.Run(tc.currency+"_"+tc.amount, func(t *testing.T) {
			amount := decimal.RequireFromString(tc.amount)
			assert.Equal(t, tc.formatted, setting.FormatWaffoPancakeAmount(amount, tc.currency))
			assert.Equal(t, tc.minCharge, setting.WaffoPancakeMinChargeAmount(tc.currency).String())
		})
	}
}

func TestCreateWaffoPancakeCheckoutSessionSendsConfiguredCurrency(t *testing.T) {
	api := newFakePancakeAPI(t, `{}`)
	setting.WaffoPancakeCurrency = "USD"

	_, err := CreateWaffoPancakeCheckoutSession(context.Background(), &WaffoPancakeCreateSessionParams{
		ProductID:               testPancakeTopUpID,
		Currency:                "JPY",
		BuyerIdentity:           WaffoPancakeBuyerIdentityFromUserID(7),
		PriceSnapshot:           &WaffoPancakePriceSnapshot{Amount: "1500", TaxCategory: "saas"},
		OrderMerchantExternalID: "WAFFO_PANCAKE-7-1-abc",
	})
	require.NoError(t, err)

	calls := api.calls("/v1/actions/checkout/create-session")
	require.Len(t, calls, 1)
	assert.Equal(t, "JPY", calls[0]["currency"])
	assert.Equal(t, map[string]any{"amount": "1500", "taxCategory": "saas"}, calls[0]["priceSnapshot"])
}

func TestCreateWaffoPancakePrimaryProductSeedsPriceInConfiguredCurrency(t *testing.T) {
	api := newFakePancakeAPI(t, `{}`)
	setting.WaffoPancakeCurrency = "JPY"

	_, err := CreateWaffoPancakePrimaryProduct(context.Background(), testPancakeMerchantID, setting.WaffoPancakePrivateKey, testPancakeStoreID, "")
	require.NoError(t, err)

	calls := api.calls("/v1/actions/onetime-product/create-product")
	require.Len(t, calls, 1)
	assert.Equal(t, map[string]any{"JPY": map[string]any{"amount": "1", "taxCategory": "saas"}}, calls[0]["prices"])
}

func TestSaveWaffoPancakeConfigRejectsInvalidCurrencyWithoutSaving(t *testing.T) {
	api := newFakePancakeAPI(t, `{}`)
	setupPancakeSaveDB(t)

	for _, code := range []string{"usd", "XXX", "ZZZ", "DOLLAR"} {
		_, err := SaveWaffoPancakeConfig(context.Background(), testPancakeMerchantID, "", "", code, testPancakeStoreID, testPancakeTopUpID)
		require.ErrorIs(t, err, ErrWaffoPancakeInvalidCurrency, code)
	}
	assert.Equal(t, "USD", setting.WaffoPancakeCurrency)
	assert.Empty(t, savedOption(t, "WaffoPancakeCurrency"))
	assert.Empty(t, api.calls("/v1/graphql"))
}

const pancakeProductsWithUSDOnly = `{"stores":[{"onetimeProducts":[
	{"id":"` + testPancakeTopUpID + `","prices":[{"currency":"USD","priceInfo":{"amount":"1.00","taxCategory":"saas"}}]},
	{"id":"` + testPancakePlanID + `","prices":[{"currency":"USD","priceInfo":{"amount":"9.99","taxCategory":"saas"}}]}
]}]}`

func TestSaveWaffoPancakeConfigAddsNewCurrencyPriceToBoundProducts(t *testing.T) {
	api := newFakePancakeAPI(t, pancakeProductsWithUSDOnly)
	setupPancakeSaveDB(t,
		model.SubscriptionPlan{Id: 1, Title: "Pro", PriceAmount: 1500, Currency: "USD", DurationUnit: model.SubscriptionDurationMonth, DurationValue: 1, WaffoPancakeProductId: testPancakePlanID},
		model.SubscriptionPlan{Id: 2, Title: "Epay only", PriceAmount: 5, Currency: "USD", DurationUnit: model.SubscriptionDurationMonth, DurationValue: 1},
	)

	result, err := SaveWaffoPancakeConfig(context.Background(), testPancakeMerchantID, "", "", "JPY", testPancakeStoreID, testPancakeTopUpID)
	require.NoError(t, err)

	assert.Equal(t, "JPY", setting.WaffoPancakeCurrency)
	assert.Equal(t, "JPY", savedOption(t, "WaffoPancakeCurrency"))
	require.NotNil(t, result)
	assert.Equal(t, 1, result.PlanCount)
	assert.Equal(t, []string{testPancakeTopUpID, testPancakePlanID}, result.UpdatedProducts)

	updates := api.calls("/v1/actions/onetime-product/update-product")
	require.Len(t, updates, 2)
	assert.Equal(t, map[string]any{
		"USD": map[string]any{"amount": "1.00", "taxCategory": "saas"},
		"JPY": map[string]any{"amount": "1", "taxCategory": "saas"},
	}, updates[0]["prices"], "existing USD price is kept")
	assert.Equal(t, map[string]any{"amount": "1500", "taxCategory": "saas"}, updates[1]["prices"].(map[string]any)["JPY"])
	assert.Len(t, api.calls("/v1/actions/onetime-product/publish-product"), 2)
}

func TestSaveWaffoPancakeConfigKeepsOldCurrencyWhenPriceSyncFails(t *testing.T) {
	api := newFakePancakeAPI(t, pancakeProductsWithUSDOnly)
	api.failPaths["/v1/actions/onetime-product/publish-product"] = true
	setupPancakeSaveDB(t)

	_, err := SaveWaffoPancakeConfig(context.Background(), testPancakeMerchantID, "", "", "JPY", testPancakeStoreID, testPancakeTopUpID)

	var syncErr *WaffoPancakePriceSyncError
	require.ErrorAs(t, err, &syncErr)
	assert.Contains(t, syncErr.Error(), testPancakeTopUpID)
	assert.Equal(t, "USD", setting.WaffoPancakeCurrency)
	assert.Empty(t, savedOption(t, "WaffoPancakeCurrency"))
}

func TestSaveWaffoPancakeConfigSkipsSyncWhenCurrencyUnchanged(t *testing.T) {
	api := newFakePancakeAPI(t, pancakeProductsWithUSDOnly)
	setupPancakeSaveDB(t)

	result, err := SaveWaffoPancakeConfig(context.Background(), testPancakeMerchantID, "", "", "", testPancakeStoreID, testPancakeTopUpID)
	require.NoError(t, err)

	assert.Nil(t, result)
	assert.Equal(t, "USD", savedOption(t, "WaffoPancakeCurrency"), "blank currency keeps the current value")
	assert.Empty(t, api.calls("/v1/graphql"))
}

func TestPancakeSiteQuote(t *testing.T) {
	general := operation_setting.GetGeneralSetting()
	saved := *general
	oldTable := checkoutRates.table
	oldUnit := common.QuotaPerUnit
	oldCur := setting.WaffoPancakeCurrency
	oldDiscount := operation_setting.GetPaymentSetting().AmountDiscount
	t.Cleanup(func() {
		*general = saved
		checkoutRates.table = oldTable
		common.QuotaPerUnit = oldUnit
		setting.WaffoPancakeCurrency = oldCur
		operation_setting.GetPaymentSetting().AmountDiscount = oldDiscount
	})
	general.CustomCurrencySymbol = "MC"
	general.CustomCurrencyExchangeRate = 6.65
	common.QuotaPerUnit = 500000
	setting.WaffoPancakeCurrency = "USD"
	operation_setting.GetPaymentSetting().AmountDiscount = nil
	now := time.Now().Unix()
	checkoutRates.table = &erRates{Base: "USD", Updated: now, Next: now + 3600, Rates: map[string]float64{"USD": 1, "CNY": 6.70}}
	cfg := setting.PancakePricing{Enabled: true, Source: "er", Anchor: "CNY", Face: 1}
	q, token, err := NewPancakeQuote(t.Context(), cfg, 5, "default", 10)
	require.NoError(t, err)
	assert.Equal(t, "1.49", q.Price)
	assert.Equal(t, 751880, q.Quota)
	checkoutRates.table.Rates["CNY"] = 7
	locked, err := VerifyPancakeQuote(token, cfg, 5, "default", 10)
	require.NoError(t, err)
	assert.Equal(t, q, locked)
	_, err = VerifyPancakeQuote(token, cfg, 6, "default", 10)
	assert.Error(t, err)
	_, err = VerifyPancakeQuote(token, cfg, 5, "default", 100)
	assert.Error(t, err)
	fresh, _, err := NewPancakeQuote(t.Context(), cfg, 5, "default", 10)
	require.NoError(t, err)
	assert.Equal(t, "1.43", fresh.Price)
	assert.Equal(t, q.Quota, fresh.Quota)
	operation_setting.GetPaymentSetting().AmountDiscount = map[int]float64{10: 0.9}
	checkoutRates.table.Rates["CNY"] = 6.70
	fresh, _, err = NewPancakeQuote(t.Context(), cfg, 5, "default", 10)
	require.NoError(t, err)
	assert.Equal(t, "1.34", fresh.Price)
	assert.Equal(t, q.Quota, fresh.Quota)
	_, err = VerifyPancakeQuote(token, cfg, 5, "default", 10)
	assert.Error(t, err)
	cfg.Source = "waffo"
	_, _, err = NewPancakeQuote(t.Context(), cfg, 5, "default", 10)
	assert.Error(t, err)
	setting.WaffoPancakeCurrency = "CNY"
	fresh, _, err = NewPancakeQuote(t.Context(), cfg, 5, "default", 10)
	require.NoError(t, err)
	assert.Equal(t, "9.00", fresh.Price)
}

func TestPancakeLocalPaymentChecks(t *testing.T) {
	var row pancakePayment
	require.NoError(t, common.UnmarshalJsonStr(`{
		"id":"pay","orderId":"ord","orderMerchantExternalId":"mc","status":"succeeded","refundStatus":"none",
		"amount":{"amount":"149","currency":"USD","display":"1.49"},
		"snapshotAmountDetails":{"currency":"USD","subtotal":"1.49","taxAmount":"0","total":"1.49","listTotal":"1.49"},
		"pspAmountDetails":{"amount":"1.49","currency":"USD","settlementCurrency":"CNY","settlementAmount":"10.28"}
	}`, &row))
	q := PancakeQuote{Price: "1.49", Currency: "USD"}
	verify := func(rows ...pancakePayment) (*model.VerifiedPancakePayment, error) {
		return verifyPancakePayment(q, "mc", "ord", "pay", rows)
	}
	paid, err := verify(row)
	require.NoError(t, err)
	assert.Equal(t, "1.49", paid.PaidAmount)
	assert.Equal(t, "10.28", paid.SettlementAmount)
	_, err = verify(row, row)
	assert.Error(t, err)
	for _, tc := range []struct {
		name   string
		change func(*pancakePayment)
	}{
		{"wrong minor units", func(p *pancakePayment) { p.Amount.Amount = "148" }},
		{"wrong display", func(p *pancakePayment) { p.Amount.Display = "1.39" }},
		{"wrong currency", func(p *pancakePayment) { p.Amount.Currency = "CNY" }},
		{"wrong PSP amount", func(p *pancakePayment) { p.PSPAmountDetails.Amount = "1.48" }},
		{"wrong PSP currency", func(p *pancakePayment) { p.PSPAmountDetails.Currency = "CNY" }},
		{"wrong settlement", func(p *pancakePayment) { p.PSPAmountDetails.SettlementCurrency = "USD" }},
		{"inconsistent tax", func(p *pancakePayment) { p.SnapshotAmountDetails.TaxAmount = "0.01" }},
		{"discount applied", func(p *pancakePayment) { p.SnapshotAmountDetails.DiscountAmount = "0.01" }},
		{"refund unknown", func(p *pancakePayment) { p.RefundStatus = "" }},
		{"partial refund", func(p *pancakePayment) { p.RefundStatus = "partial" }},
		{"refunded", func(p *pancakePayment) { p.RefundStatus = "refunded" }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			bad := row
			tc.change(&bad)
			_, err := verify(bad)
			assert.Error(t, err)
		})
	}
	row.PSPAmountDetails.SettlementCurrency = ""
	row.PSPAmountDetails.SettlementAmount = ""
	_, err = verify(row)
	require.NoError(t, err)
}

// pendingPancakeMC creates a pending top-up with a locked quote and a pre-existing gift balance.
func pendingPancakeMC(t *testing.T, id, currency, price string) (PancakeQuote, *model.TopUp) {
	t.Helper()
	setupPancakeSaveDB(t)
	oldLog := model.LOG_DB
	model.LOG_DB = model.DB
	t.Cleanup(func() { model.LOG_DB = oldLog })
	require.NoError(t, model.DB.AutoMigrate(&model.User{}, &model.Log{}, &model.TopUp{}))
	require.NoError(t, model.DB.Create(&model.User{Id: 42, Username: "buyer", Quota: 7, QuotaGift: 7}).Error)
	q := PancakeQuote{ID: id, User: 42, Store: testPancakeStoreID, Amount: 10, Quota: 751880, Price: price, Currency: currency}
	raw, err := common.Marshal(q)
	require.NoError(t, err)
	order := model.TopUp{TradeNo: model.PancakeMCTradePrefix + q.ID, UserId: q.User, Amount: q.Amount, Currency: q.Currency, Money: decimal.RequireFromString(price).InexactFloat64(), PaymentProvider: model.PaymentProviderWaffoPancake, Status: common.TopUpStatusPending, CreditQuota: q.Quota, PricingSnapshot: string(raw)}
	require.NoError(t, order.Insert())
	return q, &order
}

func TestPancakeReconcileSDK(t *testing.T) {
	api := newFakePancakeAPI(t, `{"payments":[{
		"id":"pay","orderId":"ord","orderMerchantExternalId":"WAFFO_PANCAKE-MC-sdk","status":"succeeded","refundStatus":"none",
		"amount":{"amount":"159","currency":"USD","display":"1.59"},
		"snapshotAmountDetails":{"currency":"USD","subtotal":"1.49","taxAmount":"0.10","total":"1.59","listTotal":"1.59"},
		"pspAmountDetails":{"amount":"1.59","currency":"USD","settlementCurrency":"CNY","settlementAmount":"10.97"}
	}]}`)
	q, order := pendingPancakeMC(t, "sdk", "USD", "1.49")
	event := &WaffoPancakeWebhookData{Mode: "test", StoreID: testPancakeStoreID, OrderID: "ord", PaymentID: "other", Currency: "USD", Amount: "1.59"}
	require.Error(t, ReconcilePancakeTopUp(t.Context(), order.TradeNo, event))
	event.PaymentID = "pay"
	event.Amount = "0.01"
	require.Error(t, ReconcilePancakeTopUp(t.Context(), order.TradeNo, event))
	event.Amount = "1.59"
	assert.Equal(t, common.TopUpStatusPending, model.GetTopUpByTradeNo(order.TradeNo).Status)
	for range 2 {
		require.NoError(t, ReconcilePancakeTopUp(t.Context(), order.TradeNo, event))
	}
	saved := model.GetTopUpByTradeNo(order.TradeNo)
	assert.Equal(t, "1.59", saved.PaidAmount)
	assert.Equal(t, "10.97", saved.SettlementAmount)
	var user model.User
	require.NoError(t, model.DB.First(&user, 42).Error)
	assert.Equal(t, q.Quota, user.QuotaTopup)
	require.Len(t, api.calls("/v1/graphql"), 3)
	require.NoError(t, model.AttachRefundOffers(42, []*model.TopUp{saved}))
	require.Equal(t, &model.RefundOffer{Mode: "self", Quota: q.Quota, Amount: "1.59"}, saved.RefundOffer, "refund the tax-inclusive payment in the order currency, not the local FX amount")
}

// Model the merchant response for an already paid CNY order. An administrator
// may retry before a late webhook arrives, but only one credit may land.
func TestPancakeReconcilePendingCNY(t *testing.T) {
	api := newFakePancakeAPI(t, `{"payments":[{
		"id":"PAY_test","orderId":"ORD_test","orderMerchantExternalId":"WAFFO_PANCAKE-MC-cny",
		"status":"succeeded","refundStatus":"none",
		"amount":{"amount":"1000","currency":"CNY","display":"10.00"},
		"snapshotAmountDetails":{"currency":"CNY","subtotal":"10.00","listTotal":"10.00","discountAmount":"0.00","taxAmount":"0.00","total":"10.00"},
		"pspAmountDetails":{"amount":"10.00","currency":"CNY","settlementCurrency":"CNY","settlementAmount":"10.00"}
	}]}`)
	q, order := pendingPancakeMC(t, "cny", "CNY", "10.00")
	api.mu.Lock()
	api.failPaths["/v1/graphql"] = true
	api.mu.Unlock()
	require.Error(t, ReconcilePancakeTopUp(t.Context(), order.TradeNo, nil))
	require.Equal(t, common.TopUpStatusPending, model.GetTopUpByTradeNo(order.TradeNo).Status)
	api.mu.Lock()
	delete(api.failPaths, "/v1/graphql")
	api.mu.Unlock()
	require.NoError(t, ReconcilePancakeTopUp(t.Context(), order.TradeNo, nil))
	event := &WaffoPancakeWebhookData{Mode: "prod", StoreID: q.Store, OrderID: "ORD_test", PaymentID: "PAY_test", Currency: q.Currency, Amount: q.Price}
	require.NoError(t, ReconcilePancakeTopUp(t.Context(), order.TradeNo, event))
	saved := model.GetTopUpByTradeNo(order.TradeNo)
	require.NotNil(t, saved)
	assert.Equal(t, common.TopUpStatusSuccess, saved.Status)
	assert.Equal(t, q.Price, saved.PaidAmount)
	assert.Equal(t, event.PaymentID, saved.ProviderPaymentID)
	assert.Equal(t, event.OrderID, saved.ProviderOrderID)
	assert.Equal(t, q.Price, saved.SettlementAmount)
	var user model.User
	require.NoError(t, model.DB.First(&user, q.User).Error)
	assert.Equal(t, q.Quota+7, user.Quota)
	assert.Equal(t, q.Quota, user.QuotaTopup)
	var logs int64
	require.NoError(t, model.LOG_DB.Model(&model.Log{}).Where("user_id = ? AND type = ?", q.User, model.LogTypeTopup).Count(&logs).Error)
	assert.Equal(t, int64(1), logs)
	require.Len(t, api.calls("/v1/graphql"), 2)
	require.NoError(t, model.AttachRefundOffers(q.User, []*model.TopUp{saved}))
	assert.Equal(t, &model.RefundOffer{Mode: "self", Quota: q.Quota, Amount: q.Price}, saved.RefundOffer)
}

// Start from a real payment and a partial debit. Only the provider is simulated.
func pendingPancakeRefund(t *testing.T) (*fakePancakeAPI, *model.TopUp, WaffoPancakeWebhookEvent) {
	t.Helper()
	api := newFakePancakeAPI(t, `{"payments":[{
		"id":"PAY_one","orderId":"ORD_one","orderMerchantExternalId":"trade","status":"succeeded","refundStatus":"none",
		"amount":{"amount":"1000","currency":"USD","display":"10.00"},
		"snapshotAmountDetails":{"subtotal":"9.00","listTotal":"10.00","taxAmount":"1.00","currency":"USD","total":"10.00"},
		"pspAmountDetails":{"amount":"10.00","currency":"USD"}
	}]}`)
	setupPancakeSaveDB(t)
	oldDB, unit := model.LOG_DB, common.QuotaPerUnit
	model.LOG_DB, common.QuotaPerUnit = model.DB, 100
	t.Cleanup(func() { model.LOG_DB, common.QuotaPerUnit = oldDB, unit })
	require.NoError(t, model.DB.AutoMigrate(&model.User{}, &model.TopUp{}, &model.Log{}))
	require.NoError(t, model.DB.Create(&model.User{Id: 42, Username: "buyer"}).Error)
	o := &model.TopUp{TradeNo: "trade", UserId: 42, Amount: 1, Money: 9, Currency: "USD", PaymentProvider: model.PaymentProviderWaffoPancake, Status: common.TopUpStatusPending}
	require.NoError(t, o.Insert())
	// A signed order.completed notification omitted the payment ID.
	require.NoError(t, CompletePancakeWebhookPayment(t.Context(), o.TradeNo, &WaffoPancakeWebhookData{Mode: "test", StoreID: testPancakeStoreID, OrderID: "ORD_one", Currency: "USD", Amount: "10.00"}))
	_, err := model.ReserveUserBalance(o.UserId, "default", 25)
	require.NoError(t, err)
	o = model.GetTopUpByTradeNo(o.TradeNo)
	require.NotNil(t, o)
	require.NoError(t, model.AttachRefundOffers(o.UserId, []*model.TopUp{o}))
	require.Equal(t, &model.RefundOffer{Mode: "self", Quota: 75, Amount: "7.50"}, o.RefundOffer)
	o, err = model.RequestPancakeRefund(o.UserId, o.TradeNo, "private reason", *o.RefundOffer)
	require.NoError(t, err)
	event := WaffoPancakeWebhookEvent{StoreID: testPancakeStoreID, Mode: "test", EventType: "refund.succeeded", Data: WaffoPancakeWebhookData{OrderMerchantExternalID: "trade", OrderID: "ORD_one", PaymentID: "PAY_one", Currency: "USD", Amount: "7.5", RefundReference: o.Refund.Reference, RefundStatus: "succeeded"}}
	return api, o, event
}

func TestPancakeRefundMerchantAndCallbacks(t *testing.T) {
	api, o, event := pendingPancakeRefund(t)
	api.refund = func(w http.ResponseWriter) {
		_, _ = fmt.Fprintf(w, `{"data":{"ticket":{"id":"TKT_one","subjectId":"PAY_one","status":"processing","refundTicketMerchantExternalId":%q}}}`, o.Refund.Reference)
	}
	submitted, err := SubmitPancakeRefund(t.Context(), o)
	require.NoError(t, err)
	assert.Equal(t, model.RefundProcessing, submitted.Refund.State)
	assert.Equal(t, "TKT_one", submitted.Refund.TicketID)
	calls := api.calls(refundTicketPath)
	require.Len(t, calls, 1)
	assert.Equal(t, "PAY_one", calls[0]["paymentId"])
	assert.Equal(t, o.Refund.Reference, calls[0]["refundTicketMerchantExternalId"])
	assert.Equal(t, map[string]any{"currency": "USD", "amount": "7.50"}, calls[0]["requestedAmount"])
	assert.NotContains(t, calls[0]["reason"], o.Refund.Reason)
	for _, change := range []func(*WaffoPancakeWebhookEvent){
		func(e *WaffoPancakeWebhookEvent) { e.Mode = "prod" },
		func(e *WaffoPancakeWebhookEvent) { e.Data.RefundStatus = "failed" },
		func(e *WaffoPancakeWebhookEvent) { e.Data.PaymentID = "another payment" },
		func(e *WaffoPancakeWebhookEvent) { e.Data.Amount = "10.00" },
		func(e *WaffoPancakeWebhookEvent) { e.Data.Currency = "CNY" },
	} {
		wrong := event
		change(&wrong)
		assert.Error(t, HandlePancakeRefundEvent(&wrong))
	}
	stale := event
	stale.Data.RefundReference = "old_reference"
	require.NoError(t, HandlePancakeRefundEvent(&stale))
	assert.Equal(t, model.RefundProcessing, model.GetTopUpByTradeNo(o.TradeNo).Refund.State)
	for range 2 {
		require.NoError(t, HandlePancakeRefundEvent(&event))
	}
	assert.Equal(t, model.RefundSucceeded, model.GetTopUpByTradeNo(o.TradeNo).Refund.State)
	var user model.User
	require.NoError(t, model.DB.First(&user, o.UserId).Error)
	assert.Zero(t, user.Quota)
}

func TestPancakeRefundFailureBeforeTicketResponse(t *testing.T) {
	api, o, event := pendingPancakeRefund(t)
	event.EventType, event.Data.RefundStatus = "refund.failed", "failed"
	api.refund = func(w http.ResponseWriter) {
		assert.NoError(t, HandlePancakeRefundEvent(&event))
		_, _ = fmt.Fprintf(w, `{"data":{"ticket":{"id":"TKT_one","subjectId":"PAY_one","status":"processing","refundTicketMerchantExternalId":%q}}}`, o.Refund.Reference)
	}
	result, err := SubmitPancakeRefund(t.Context(), o)
	require.NoError(t, err)
	assert.Equal(t, model.RefundFailed, result.Refund.State)
	require.NoError(t, HandlePancakeRefundEvent(&event))
	var user model.User
	require.NoError(t, model.DB.First(&user, o.UserId).Error)
	assert.Equal(t, 75, user.Quota)
	require.NoError(t, model.AttachRefundOffers(o.UserId, []*model.TopUp{result}))
	retry, err := model.RequestPancakeRefund(o.UserId, o.TradeNo, "", *result.RefundOffer)
	require.NoError(t, err)
	assert.NotEqual(t, o.Refund.Reference, retry.Refund.Reference)
	require.NoError(t, HandlePancakeRefundEvent(&event))
	assert.Equal(t, model.RefundProcessing, model.GetTopUpByTradeNo(o.TradeNo).Refund.State)
}

func TestPancakeRefundReconciliation(t *testing.T) {
	api, o, _ := pendingPancakeRefund(t)
	api.refund = func(w http.ResponseWriter) {
		w.WriteHeader(http.StatusBadGateway)
		_, _ = io.WriteString(w, "unconfirmed")
	}
	_, err := SubmitPancakeRefund(t.Context(), o)
	require.ErrorIs(t, err, refundUnconfirmed)
	api.mu.Lock()
	api.graphql = `{"refunds":[],"refundTickets":[]}`
	api.mu.Unlock()
	_, err = SyncPancakeRefund(t.Context(), o)
	require.ErrorIs(t, err, refundUnconfirmed)
	require.Len(t, api.calls(refundTicketPath), 1)
	require.NoError(t, model.DB.Model(o).Update("refund_submitted_at", common.GetTimestamp()-120).Error)
	o = model.GetTopUpByTradeNo(o.TradeNo)
	api.mu.Lock()
	api.failPaths[refundTicketPath] = true
	api.mu.Unlock()
	_, err = SyncPancakeRefund(t.Context(), o)
	require.ErrorIs(t, err, refundUnconfirmed)
	calls := api.calls(refundTicketPath)
	require.Len(t, calls, 2)
	assert.Equal(t, calls[0], calls[1])
	require.Equal(t, model.RefundProcessing, model.GetTopUpByTradeNo(o.TradeNo).Refund.State)
	api.mu.Lock()
	api.graphql = fmt.Sprintf(`{"refunds":[],"refundTickets":[{"id":"ticket","status":"processing","refundTicketMerchantExternalId":%q}]}`, o.Refund.Reference)
	api.mu.Unlock()
	current, err := SyncPancakeRefund(t.Context(), o)
	require.NoError(t, err)
	require.Equal(t, "ticket", current.Refund.TicketID)
	for _, amount := range []string{"9.00", "7.50"} {
		api.mu.Lock()
		api.graphql = fmt.Sprintf(`{"refunds":[{"ticketId":"ticket","status":"succeeded","orderMerchantExternalId":"trade","paymentId":"PAY_one","refundTicketMerchantExternalId":%q,"pspAmountDetails":{"currency":"USD","amount":%q}}],"refundTickets":[]}`, o.Refund.Reference, amount)
		api.mu.Unlock()
		result, err := SyncPancakeRefund(t.Context(), current)
		if amount == "9.00" {
			require.ErrorIs(t, err, refundUnconfirmed)
			continue
		}
		require.NoError(t, err)
		assert.Equal(t, model.RefundSucceeded, result.Refund.State)
	}
	assert.Len(t, api.calls(refundTicketPath), 2)
}

func TestPancakeRefundProviderRejectsRequest(t *testing.T) {
	api, o, _ := pendingPancakeRefund(t)
	api.failPaths[refundTicketPath] = true
	result, err := SubmitPancakeRefund(t.Context(), o)
	require.NoError(t, err)
	assert.Equal(t, model.RefundFailed, result.Refund.State)
	var user model.User
	require.NoError(t, model.DB.First(&user, o.UserId).Error)
	assert.Equal(t, 75, user.QuotaTopup)
}
