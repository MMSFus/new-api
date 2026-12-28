package service

import (
	"context"
	"crypto/hmac"
	"encoding/base64"
	"math"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/shopspring/decimal"
)

var checkoutRates struct {
	sync.Mutex
	table   *erRates
	retryAt int64
}

// One USD table supplies both legs. Never publish checkout rates to model pricing.
func checkoutRateTable(ctx context.Context, now int64) (*erRates, error) {
	checkoutRates.Lock()
	defer checkoutRates.Unlock()
	cached := checkoutRates.table
	if cached != nil && now < cached.Next && now < cached.Updated+36*3600 {
		return cached, nil
	}
	if now >= checkoutRates.retryAt {
		checkoutRates.retryAt = now + 60
		ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
		defer cancel()
		table, err := (&OpenERAPISource{URL: exchangeRateOpenERAPIURL}).fetchRates(ctx)
		if err == nil && table.Base == "USD" && table.Updated <= now+300 && table.Updated+36*3600 > now && table.Next > table.Updated && table.Rates["USD"] == 1 && (cached == nil || table.Updated >= cached.Updated) {
			checkoutRates.table = table
			return table, nil
		}
	}
	if cached != nil && now < cached.Updated+36*3600 {
		return cached, nil
	}
	return nil, common.NewMessage(exchangeRateRequestFailedKey)
}

// PancakeQuote is the immutable checkout contract. Monetary strings use major units.
type PancakeQuote struct {
	ID          string                 `json:"id"`
	User        int                    `json:"user"`
	Group       string                 `json:"group"`
	Config      setting.PancakePricing `json:"config"`
	Product     string                 `json:"product"`
	Store       string                 `json:"store"`
	Amount      int64                  `json:"amount"`
	Symbol      string                 `json:"symbol"`
	Quota       int                    `json:"quota"`
	Currency    string                 `json:"currency"`
	Price       string                 `json:"price"`
	AnchorRate  float64                `json:"anchor_rate"`
	ProductRate float64                `json:"product_rate"`
	Updated     int64                  `json:"updated"`
	Expires     int64                  `json:"expires"`
	Ratio       float64                `json:"ratio"`
	Discount    float64                `json:"discount"`
}

func validCheckoutRate(code string, rate float64) bool {
	if code == "USD" {
		return rate == 1
	}
	if code == "CNY" {
		return rate > minAcceptedUSDToCNYRate && rate < maxAcceptedUSDToCNYRate
	}
	return rate > 0 && !math.IsInf(rate, 0)
}

// Price and credit are independent. Round only at the currency and ledger boundaries.
func (q *PancakeQuote) calculate() error {
	if err := q.Config.Validate(q.Currency); err != nil {
		return err
	}
	if q.Config.Anchor != q.Currency && (!validCheckoutRate(q.Config.Anchor, q.AnchorRate) || !validCheckoutRate(q.Currency, q.ProductRate)) {
		return common.NewMessage(exchangeRateInvalidResponseKey)
	}
	common.OptionMapRWMutex.RLock()
	units := operation_setting.GetGeneralSetting().CustomCurrencyExchangeRate
	q.Symbol = operation_setting.GetGeneralSetting().CustomCurrencySymbol
	perUnit := common.QuotaPerUnit
	q.Discount = operation_setting.GetPaymentSetting().AmountDiscount[int(q.Amount)]
	common.OptionMapRWMutex.RUnlock()
	q.Ratio = common.GetTopupGroupRatio(q.Group)
	if q.Ratio == 0 {
		q.Ratio = 1
	}
	if q.Discount == 0 {
		q.Discount = 1
	}
	for _, n := range []float64{units, perUnit, q.Ratio, q.Discount, q.Config.Face} {
		if !(n > 0) || math.IsInf(n, 0) {
			return common.NewMessage("Invalid parameters")
		}
	}
	if q.Amount <= 0 || q.Amount > int64(common.MaxWalletQuota) {
		return common.NewMessage("Invalid parameters")
	}
	amount := decimal.NewFromInt(q.Amount)
	quota, err := common.WalletQuotaFromDecimalStrict(amount.Mul(decimal.NewFromFloat(perUnit)).DivRound(decimal.NewFromFloat(units), 0))
	if err != nil || quota <= 0 {
		return common.NewMessage("Invalid top-up quota")
	}
	q.Quota = quota
	price := amount.Mul(decimal.NewFromFloat(q.Config.Face)).Mul(decimal.NewFromFloat(q.Ratio)).Mul(decimal.NewFromFloat(q.Discount)).Mul(decimal.NewFromFloat(q.ProductRate)).DivRound(decimal.NewFromFloat(q.AnchorRate), setting.WaffoPancakeCurrencyScale(q.Currency))
	if price.LessThan(setting.WaffoPancakeMinChargeAmount(q.Currency)) {
		return common.NewMessage("Payment amount is too low")
	}
	if price.GreaterThan(decimal.NewFromInt(1_000_000_000_000)) {
		return common.NewMessage("Invalid parameters")
	}
	q.Price = setting.FormatWaffoPancakeAmount(price, q.Currency)
	return nil
}

// NewPancakeQuote locks a rate for up to ten minutes and binds it to this buyer.
func NewPancakeQuote(ctx context.Context, p setting.PancakePricing, user int, group string, amount int64) (PancakeQuote, string, error) {
	now := time.Now().Unix()
	q := PancakeQuote{ID: common.GetUUID(), User: user, Group: group, Amount: amount, Config: p, Currency: setting.GetWaffoPancakeCurrency(), Product: setting.WaffoPancakeProductID, Store: setting.WaffoPancakeStoreID, AnchorRate: 1, ProductRate: 1, Expires: now + 600}
	if !p.Enabled {
		return q, "", common.NewMessage("Invalid parameters")
	}
	if err := p.Validate(q.Currency); err != nil {
		return q, "", err
	}
	if p.Anchor != q.Currency {
		if p.Source != "er" {
			return q, "", common.NewMessage("Invalid parameters")
		}
		table, err := checkoutRateTable(ctx, now)
		if err != nil {
			return q, "", err
		}
		q.AnchorRate = table.Rates[p.Anchor]
		q.ProductRate = table.Rates[q.Currency]
		q.Updated = table.Updated
		q.Expires = min(q.Expires, table.Updated+36*3600)
	}
	if err := q.calculate(); err != nil {
		return q, "", err
	}
	raw, err := common.Marshal(q)
	if err != nil {
		return q, "", err
	}
	data := base64.RawURLEncoding.EncodeToString(raw)
	return q, data + "." + common.GenerateHMAC("pancake-quote-v1:"+data), nil
}

// VerifyPancakeQuote accepts the signed price only while the buyer, ledger and
// merchant configuration still match. No network refresh is needed at checkout.
func VerifyPancakeQuote(token string, p setting.PancakePricing, user int, group string, amount int64) (PancakeQuote, error) {
	var q PancakeQuote
	invalid := common.NewMessage("Quote changed or expired. Please request a new quote.")
	data, sig, ok := strings.Cut(token, ".")
	if !ok || len(token) > 8192 || !hmac.Equal([]byte(sig), []byte(common.GenerateHMAC("pancake-quote-v1:"+data))) {
		return q, invalid
	}
	raw, err := base64.RawURLEncoding.DecodeString(data)
	if err != nil || common.Unmarshal(raw, &q) != nil || !p.Enabled || q.Config != p || q.User != user || q.Group != group || q.Amount != amount || q.Expires <= time.Now().Unix() || q.Currency != setting.GetWaffoPancakeCurrency() || q.Product != setting.WaffoPancakeProductID || q.Store != setting.WaffoPancakeStoreID {
		return q, invalid
	}
	check := q
	if check.calculate() != nil || check != q {
		return q, invalid
	}
	return q, nil
}
