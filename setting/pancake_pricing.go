package setting

import (
	"math"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"
)

const PancakePricingKey = "PancakeTopupPricing"

// PancakePricing is published as one option so a quote never mixes two anchors.
type PancakePricing struct {
	Enabled bool    `json:"enabled"`
	Anchor  string  `json:"anchor"`
	Face    float64 `json:"face"`
	Source  string  `json:"source"`
}

func ParsePancakePricing(raw string) (PancakePricing, error) {
	var p PancakePricing
	if raw == "" {
		return p, nil
	}
	if common.UnmarshalJsonStr(raw, &p) != nil || !p.validFields() {
		return p, common.NewMessage("Invalid parameters")
	}
	return p, nil
}

func (p PancakePricing) validFields() bool {
	return ValidateWaffoPancakeCurrency(p.Anchor) == nil && p.Face > 0 && !math.IsInf(p.Face, 0) && (p.Source == "er" || p.Source == "waffo")
}

// Waffo can handle buyer-local conversion when we submit the anchor currency.
// No documented pre-checkout FX quote exists for a different product currency.
func (p PancakePricing) Validate(currency string) error {
	if !p.Enabled {
		return nil
	}
	if p.Source == "waffo" && p.Anchor != currency {
		return common.NewMessage("Waffo requires the product currency to match the anchor currency")
	}
	g := operation_setting.GetGeneralSetting()
	if !p.validFields() || !(g.CustomCurrencyExchangeRate > 0) || !(common.QuotaPerUnit > 0) ||
		ValidateWaffoPancakeCurrency(currency) != nil || strings.TrimSpace(g.CustomCurrencySymbol) == "" {
		return common.NewMessage("Invalid parameters")
	}
	return nil
}

func CurrentPancakePricing() (PancakePricing, error) {
	common.OptionMapRWMutex.RLock()
	defer common.OptionMapRWMutex.RUnlock()
	return ParsePancakePricing(common.OptionMap[PancakePricingKey])
}
