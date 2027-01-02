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
	for _, route := range []string{"POST /api/user/waffo-pancake/refund", "POST /api/user/waffo-pancake/refund/respond", "POST /api/user/topup/refund/issue", "POST /api/user/topup/refund/review", "POST /api/user/topup/refund/sync"} {
		rule, ok := middleware.AccessTokenRouteRule(route)
		require.True(t, ok)
		assert.Equal(t, "session", rule.Kind())
	}
	db := setupManageUserTestDB(t)
	require.NoError(t, db.AutoMigrate(&model.TopUp{}))
	store, unit := setting.WaffoPancakeStoreID, common.QuotaPerUnit
	setting.WaffoPancakeStoreID, common.QuotaPerUnit = "store", 100
	t.Cleanup(func() { setting.WaffoPancakeStoreID, common.QuotaPerUnit = store, unit })
	require.NoError(t, db.Create(&model.User{Id: 1, Username: "buyer", AffCode: "buyer"}).Error)
	require.NoError(t, db.Create(&model.User{Id: 2, Username: "operator", AffCode: "operator", Role: common.RoleAdminUser}).Error)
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
	// A dashboard session is required both for staff quotes and for dispatch.
	staff := func(handler gin.HandlerFunc, role int, token bool) gin.HandlerFunc {
		return func(c *gin.Context) {
			c.Set("role", role)
			c.Set("use_access_token", token)
			c.Set("session_id", "test-session")
			c.Set("auth_version", int64(1))
			c.Set("session_version", int64(1))
			handler(c)
		}
	}
	list := staff(GetAllTopUps, common.RoleAdminUser, false)
	issue := staff(IssuePancakeRefund, common.RoleAdminUser, false)
	path := "/api/user/topup/refund/issue"
	staffQuote := request(list, 2, "/api/user/topup", "").Get("data.items.0.refund_offer")
	require.Equal(t, "admin", staffQuote.Get("mode").Str)
	direct := fmt.Sprintf(`{"trade_no":"review-order","offer":%s,"mode":"force","reason":"private customer message"}`, staffQuote.Raw)
	for _, actor := range []struct {
		role  int
		token bool
	}{{common.RoleAdminUser, true}, {common.RoleCommonUser, false}} {
		read := staff(GetAllTopUps, actor.role, actor.token)
		write := staff(IssuePancakeRefund, actor.role, actor.token)
		assert.False(t, request(read, 2, "/api/user/topup", "").Get("data.items.0.refund_offer").Exists())
		assert.False(t, request(write, 2, path, direct).Get("success").Bool())
		assert.False(t, request(write, 2, path, strings.Replace(direct, "force", "request", 1)).Get("success").Bool())
	}
	assert.False(t, request(IssuePancakeRefund, 2, path, direct).Get("success").Bool())
	assert.False(t, request(issue, 1, path, direct).Get("success").Bool())
	for _, invalid := range []string{"", "admin", "review"} {
		assert.False(t, request(issue, 2, path, strings.Replace(direct, "force", invalid, 1)).Get("success").Bool())
	}
	assert.False(t, request(issue, 2, path, strings.Replace(direct, `"mode":"force",`, "", 1)).Get("success").Bool())
	ask := fmt.Sprintf(`{"trade_no":"review-order","offer":%s,"reason":"wrong plan"}`, offer.Raw)
	assert.False(t, request(RequestPancakeRefund, 2, "/api/user/waffo-pancake/refund", ask).Get("success").Bool())
	created := request(RequestPancakeRefund, 1, "/api/user/waffo-pancake/refund", ask)
	require.Equal(t, "review", created.Get("data.state").Str)
	ref := created.Get("data.reference").Str
	require.NotEmpty(t, ref)
	assert.False(t, request(issue, 2, path, direct).Get("success").Bool())
	assert.False(t, request(list, 2, "/api/user/topup", "").Get("data.items.0.refund_offer").Exists())
	// Long-running reviews must remain searchable after the history cutoff.
	require.NoError(t, db.Model(&order).Updates(map[string]any{"create_time": common.GetTimestamp() - 32*86400, "complete_time": common.GetTimestamp() - 32*86400}).Error)
	queue := "/api/user/topup?refunds=pending&keyword=review-order"
	pending := request(GetAllTopUps, 2, queue, "")
	require.Equal(t, "wrong plan", pending.Get("data.items.0.refund.reason").Str)
	assert.Equal(t, ref, request(GetUserTopUps, 1, "/api/user/topup/self?keyword=review-order", "").Get("data.items.0.refund.reference").Str)
	decline := fmt.Sprintf(`{"trade_no":"review-order","reference":%q,"decision":"reject","reason":"duplicate request"}`, ref)
	respond := staff(RespondPancakeRefund, common.RoleCommonUser, false)
	responsePath := "/api/user/waffo-pancake/refund/respond"
	assert.False(t, request(respond, 1, responsePath, decline).Get("success").Bool())
	reviewed := request(ReviewPancakeRefund, 2, "/api/user/topup/refund/review", decline)
	require.Equal(t, "rejected", reviewed.Get("data.state").Str)
	assert.Equal(t, int64(0), request(GetAllTopUps, 2, queue, "").Get("data.total").Int())
	assert.Equal(t, "duplicate request", request(GetUserTopUps, 1, "/api/user/topup/self", "").Get("data.items.0.refund.rejection").Str)
	var buyer model.User
	require.NoError(t, db.First(&buyer, 1).Error)
	assert.Equal(t, 100, buyer.Quota)

	// An unconfigured merchant must fail locally without a network call. This
	// verifies the admin handler dispatched and released the hold on failure.
	key := setting.WaffoPancakePrivateKey
	setting.WaffoPancakePrivateKey = ""
	t.Cleanup(func() { setting.WaffoPancakePrivateKey = key })
	other := model.TopUp{TradeNo: "direct-order", UserId: 1, Status: common.TopUpStatusPending, PaymentProvider: model.PaymentProviderWaffoPancake, Amount: 1, Currency: "USD", CreateTime: common.GetTimestamp()}
	require.NoError(t, other.Insert())
	require.NoError(t, model.CompletePancakePayment(other.TradeNo, &model.VerifiedPancakePayment{Store: "store", Mode: "test", OrderID: "ord2", ID: "pay2", PaidAmount: "9.99", Currency: "USD"}))
	quote := request(list, 2, "/api/user/topup?keyword=direct-order", "").Get("data.items.0.refund_offer")
	require.Equal(t, "admin", quote.Get("mode").Str)
	body := fmt.Sprintf(`{"trade_no":"direct-order","offer":%s,"mode":"force","reason":"private customer message"}`, quote.Raw)
	result := request(issue, 2, path, body)
	require.Equal(t, model.RefundFailed, result.Get("data.state").Str)
	assert.Equal(t, "force", result.Get("data.admin_mode").Str)
	assert.Equal(t, int64(2), result.Get("data.reviewer").Int())
	assert.False(t, request(issue, 2, path, body).Get("success").Bool())
	var entries []model.AuditLog
	require.NoError(t, model.LOG_DB.Where("action = ?", "user.topup_refund_issue").Find(&entries).Error)
	require.Len(t, entries, 1)
	assert.Equal(t, 2, entries[0].UserId)
	assert.Contains(t, entries[0].Content, fmt.Sprintf("9.99 USD for order #%d (user 1)", other.Id))
	metadata, err := common.Marshal(entries[0].Other)
	require.NoError(t, err)
	assert.NotContains(t, string(metadata), "private customer message")
	assert.Equal(t, "private customer message", request(GetUserTopUps, 1, "/api/user/topup/self?keyword=direct-order", "").Get("data.items.0.refund.reason").Str)
	require.NoError(t, db.First(&buyer, 1).Error)
	assert.Equal(t, 200, buyer.Quota)

	// The same unconfigured channel fails only after approval, never while waiting.
	quote = request(list, 2, "/api/user/topup?keyword=direct-order", "").Get("data.items.0.refund_offer")
	requestBody := fmt.Sprintf(`{"trade_no":"direct-order","mode":"request","offer":%s,"reason":"private staff reason"}`, quote.Raw)
	waiting := request(issue, 2, path, requestBody)
	require.Equal(t, model.RefundAwaitingUser, waiting.Get("data.state").Str, waiting.Raw)
	assert.Equal(t, model.RefundAdminRequest, waiting.Get("data.admin_mode").Str)
	assert.False(t, waiting.Get("data.submitted_at").Exists())
	assert.False(t, waiting.Get("data.initiator").Exists())
	ref = waiting.Get("data.reference").Str
	require.NotEmpty(t, ref)
	require.NoError(t, db.First(&buyer, 1).Error)
	assert.Equal(t, 100, buyer.Quota)
	require.NoError(t, db.Model(&other).Update("create_time", common.GetTimestamp()-32*86400).Error)
	mine := request(GetUserTopUps, 1, "/api/user/topup/self?keyword=direct-order", "").Get("data.items.0.refund")
	assert.Equal(t, "private staff reason", mine.Get("reason").Str)
	info := staff(GetTopUpInfo, common.RoleCommonUser, false)
	const infoURL = "/api/user/topup/info"
	assert.Equal(t, ref, request(info, 1, infoURL, "").Get("data.refund_confirmation.refund.reference").Str)
	assert.False(t, request(info, 2, infoURL, "").Get("data.refund_confirmation").Exists())
	assert.False(t, request(staff(GetTopUpInfo, common.RoleCommonUser, true), 1, infoURL, "").Get("data.refund_confirmation").Exists())
	assert.Equal(t, ref, request(list, 2, "/api/user/topup?refunds=pending", "").Get("data.items.0.refund.reference").Str)
	agree := fmt.Sprintf(`{"trade_no":"direct-order","reference":%q,"decision":"approve","user_id":1,"amount":"99.99"}`, ref)
	assert.False(t, request(ReviewPancakeRefund, 2, "/api/user/topup/refund/review", agree).Get("success").Bool())
	assert.False(t, request(RespondPancakeRefund, 1, responsePath, agree).Get("success").Bool())
	assert.False(t, request(staff(RespondPancakeRefund, common.RoleAdminUser, false), 2, responsePath, agree).Get("success").Bool())
	assert.False(t, request(staff(RespondPancakeRefund, common.RoleCommonUser, true), 1, responsePath, agree).Get("success").Bool())
	assert.False(t, request(respond, 1, responsePath, strings.Replace(agree, "approve", "unknown", 1)).Get("success").Bool())
	approved := request(respond, 1, responsePath, agree)
	require.Equal(t, model.RefundFailed, approved.Get("data.state").Str, approved.Raw)
	assert.Equal(t, int64(1), approved.Get("data.reviewer").Int())
	assert.Equal(t, "9.99", approved.Get("data.amount").Str)
	assert.Positive(t, approved.Get("data.submitted_at").Int())
	assert.False(t, request(respond, 1, responsePath, agree).Get("success").Bool())
	assert.False(t, request(issue, 2, path, requestBody).Get("success").Bool())

	// A refreshed request gets a new reference. Rejecting it never calls the channel.
	fresh := request(list, 2, "/api/user/topup?keyword=direct-order", "").Get("data.items.0.refund_offer")
	waiting = request(issue, 2, path, strings.Replace(requestBody, quote.Raw, fresh.Raw, 1))
	require.Equal(t, model.RefundAwaitingUser, waiting.Get("data.state").Str)
	assert.False(t, request(respond, 1, responsePath, agree).Get("success").Bool())
	decline = fmt.Sprintf(`{"trade_no":"direct-order","reference":%q,"decision":"reject","reason":"private buyer reason"}`, waiting.Get("data.reference").Str)
	declined := request(respond, 1, responsePath, decline)
	require.Equal(t, model.RefundRejected, declined.Get("data.state").Str)
	assert.Equal(t, "private buyer reason", declined.Get("data.rejection").Str)
	assert.False(t, declined.Get("data.submitted_at").Exists())
	assert.False(t, request(info, 1, infoURL, "").Get("data.refund_confirmation").Exists())
	require.NoError(t, db.First(&buyer, 1).Error)
	assert.Equal(t, 200, buyer.Quota)
	require.NoError(t, model.LOG_DB.Where("action LIKE ?", "user.topup_refund_%").Order("id").Find(&entries).Error)
	var actions []string
	for _, entry := range entries {
		actions = append(actions, entry.Action)
		data, err := common.Marshal(entry.Other)
		require.NoError(t, err)
		assert.NotContains(t, string(data)+entry.Content, "private ")
	}
	assert.Equal(t, []string{"user.topup_refund_issue", "user.topup_refund_request", "user.topup_refund_accept", "user.topup_refund_request", "user.topup_refund_decline"}, actions)
}
