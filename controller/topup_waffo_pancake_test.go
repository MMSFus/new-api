package controller

import (
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
)

func TestFormatWaffoPancakeAmount_UsesDisplayPriceString(t *testing.T) {
	testCases := []struct {
		name     string
		amount   float64
		currency string
		expected string
	}{
		{name: "whole amount", amount: 29, currency: "USD", expected: "29.00"},
		{name: "decimal amount", amount: 29.9, currency: "USD", expected: "29.90"},
		{name: "round half up to cents", amount: 29.999, currency: "USD", expected: "30.00"},
		{name: "JPY minor units", amount: 1234.5, currency: "JPY", expected: "1235"},
	}

	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			require.Equal(t, tc.expected, formatWaffoPancakeAmount(tc.amount, tc.currency))
		})
	}
}

func TestGetWaffoPancakePayMoney(t *testing.T) {
	originalUnitPrice := setting.WaffoPancakeUnitPrice
	originalQuotaDisplayType := operation_setting.GetGeneralSetting().QuotaDisplayType
	originalDiscounts := make(map[int]float64, len(operation_setting.GetPaymentSetting().AmountDiscount))
	maps.Copy(originalDiscounts, operation_setting.GetPaymentSetting().AmountDiscount)
	originalTopupGroupRatio := common.TopupGroupRatio2JSONString()

	t.Cleanup(func() {
		setting.WaffoPancakeUnitPrice = originalUnitPrice
		operation_setting.GetGeneralSetting().QuotaDisplayType = originalQuotaDisplayType
		operation_setting.GetPaymentSetting().AmountDiscount = originalDiscounts
		require.NoError(t, common.UpdateTopupGroupRatioByJSONString(originalTopupGroupRatio))
	})

	setting.WaffoPancakeUnitPrice = 2.5
	operation_setting.GetPaymentSetting().AmountDiscount = map[int]float64{
		10:                           0.8,
		int(common.QuotaPerUnit * 3): 0.5,
		20:                           0,
	}
	require.NoError(t, common.UpdateTopupGroupRatioByJSONString(`{"default":1,"vip":1.2}`))

	testCases := []struct {
		name             string
		amount           int64
		group            string
		quotaDisplayType string
		expected         float64
	}{
		{
			name:             "currency display applies unit price group ratio and discount",
			amount:           10,
			group:            "vip",
			quotaDisplayType: operation_setting.QuotaDisplayTypeUSD,
			expected:         24,
		},
		{
			name:             "tokens display converts quota to display units before pricing",
			amount:           int64(common.QuotaPerUnit * 3),
			group:            "vip",
			quotaDisplayType: operation_setting.QuotaDisplayTypeTokens,
			expected:         4.5,
		},
		{
			name:             "non-positive discount falls back to no discount",
			amount:           20,
			group:            "default",
			quotaDisplayType: operation_setting.QuotaDisplayTypeUSD,
			expected:         50,
		},
	}

	for _, tc := range testCases {
		t.Run(tc.name, func(t *testing.T) {
			operation_setting.GetGeneralSetting().QuotaDisplayType = tc.quotaDisplayType
			actual := getWaffoPancakePayMoney(tc.amount, tc.group)
			require.InDelta(t, tc.expected, actual, 0.000001)
		})
	}
}

func TestPancakeDraftPreview(t *testing.T) {
	general := operation_setting.GetGeneralSetting()
	old := *general
	unit, cur := common.QuotaPerUnit, setting.WaffoPancakeCurrency
	t.Cleanup(func() { *general = old; common.QuotaPerUnit = unit; setting.WaffoPancakeCurrency = cur })
	general.CustomCurrencyExchangeRate = 6.65
	general.CustomCurrencySymbol = "MC"
	common.QuotaPerUnit = 500000
	setting.WaffoPancakeCurrency = "CNY"
	recorder := httptest.NewRecorder()
	ctx, _ := gin.CreateTestContext(recorder)
	ctx.Request = httptest.NewRequest("POST", "/api/option/pancake/preview", strings.NewReader(`{"enabled":true,"anchor":"CNY","face":1,"source":"waffo"}`))
	PreviewPancakePricing(ctx)
	var resp struct {
		Success bool
		Data    []struct {
			Quota                int
			Price, Symbol, Quote string
		}
	}
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &resp))
	require.True(t, resp.Success)
	require.Len(t, resp.Data, 3)
	require.Equal(t, 751880, resp.Data[0].Quota)
	require.Equal(t, "10.00", resp.Data[0].Price)
	require.Empty(t, resp.Data[0].Quote)
}

func TestPancakeRefundReviewWorkflow(t *testing.T) {
	for _, route := range []string{"POST /api/user/waffo-pancake/refund", "POST /api/user/topup/refund/review", "POST /api/user/topup/refund/sync"} {
		rule, ok := middleware.AccessTokenRouteRule(route)
		require.True(t, ok)
		assert.Equal(t, "session", rule.Kind())
	}
	db := setupManageUserTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.TopUp{}))
	store, unit := setting.WaffoPancakeStoreID, common.QuotaPerUnit
	setting.WaffoPancakeStoreID, common.QuotaPerUnit = "store", 100
	t.Cleanup(func() { setting.WaffoPancakeStoreID, common.QuotaPerUnit = store, unit })
	require.NoError(t, db.Create(&model.User{Id: 1, Username: "buyer"}).Error)
	order := model.TopUp{TradeNo: "review-order", UserId: 1, Status: common.TopUpStatusPending, PaymentProvider: model.PaymentProviderWaffoPancake, Amount: 1, Currency: "USD", CreateTime: common.GetTimestamp() - 5*86400}
	require.NoError(t, order.Insert())
	require.NoError(t, model.CompletePancakePayment(order.TradeNo, &model.VerifiedPancakePayment{Store: "store", Mode: "test", OrderID: "ord", ID: "pay", PaidAmount: "9.99", Currency: "USD"}))
	require.NoError(t, db.Model(&order).Update("complete_time", common.GetTimestamp()-5*86400).Error)
	request := func(handler gin.HandlerFunc, id int, path, body string) gjson.Result {
		t.Helper()
		response := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(response)
		method := http.MethodGet
		if body != "" {
			method = http.MethodPost
		}
		c.Request = httptest.NewRequest(method, path, strings.NewReader(body))
		c.Request.Header.Set("Content-Type", "application/json")
		c.Set("id", id)
		handler(c)
		require.True(t, gjson.ValidBytes(response.Body.Bytes()), response.Body.String())
		return gjson.ParseBytes(response.Body.Bytes())
	}
	offer := request(GetUserTopUps, 1, "/api/user/topup/self", "").Get("data.items.0.refund_offer")
	require.Equal(t, "review", offer.Get("mode").Str)
	assert.False(t, request(GetAllTopUps, 2, "/api/user/topup", "").Get("data.items.0.refund_offer").Exists())
	ask := fmt.Sprintf(`{"trade_no":"review-order","offer":%s,"reason":"wrong plan"}`, offer.Raw)
	assert.False(t, request(RequestPancakeRefund, 2, "/api/user/waffo-pancake/refund", ask).Get("success").Bool())
	created := request(RequestPancakeRefund, 1, "/api/user/waffo-pancake/refund", ask)
	require.Equal(t, "review", created.Get("data.state").Str)
	ref := created.Get("data.reference").Str
	require.NotEmpty(t, ref)
	// Long-running reviews must remain searchable after the history cutoff.
	require.NoError(t, db.Model(&order).Updates(map[string]any{"create_time": common.GetTimestamp() - 32*86400, "complete_time": common.GetTimestamp() - 32*86400}).Error)
	queue := "/api/user/topup?refunds=pending&keyword=review-order"
	pending := request(GetAllTopUps, 2, queue, "")
	require.Equal(t, "wrong plan", pending.Get("data.items.0.refund.reason").Str)
	assert.Equal(t, ref, request(GetUserTopUps, 1, "/api/user/topup/self?keyword=review-order", "").Get("data.items.0.refund.reference").Str)
	decline := fmt.Sprintf(`{"trade_no":"review-order","reference":%q,"decision":"reject","reason":"duplicate request"}`, ref)
	reviewed := request(ReviewPancakeRefund, 2, "/api/user/topup/refund/review", decline)
	require.Equal(t, "rejected", reviewed.Get("data.state").Str)
	assert.Equal(t, int64(0), request(GetAllTopUps, 2, queue, "").Get("data.total").Int())
	assert.Equal(t, "duplicate request", request(GetUserTopUps, 1, "/api/user/topup/self", "").Get("data.items.0.refund.rejection").Str)
	var buyer model.User
	require.NoError(t, db.First(&buyer, 1).Error)
	assert.Equal(t, 100, buyer.Quota)
}
