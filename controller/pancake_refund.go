package controller

import (
	"context"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
)

// RequestPancakeRefund scopes the order to the authenticated wallet. A client
// can confirm an offer but cannot select the recipient, amount or review policy.
func RequestPancakeRefund(c *gin.Context) {
	var req pancakeRefundRequest
	if c.ShouldBindJSON(&req) != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	order, err := model.RequestPancakeRefund(c.GetInt("id"), req.TradeNo, req.Reason, req.Offer)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	respondPancakeRefund(c, order)
}

type pancakeRefundRequest struct {
	TradeNo string            `json:"trade_no" binding:"required"`
	Reason  string            `json:"reason"`
	Offer   model.RefundOffer `json:"offer"`
}

// Only an authenticated dashboard administrator can see or confirm another
// user's quote. The top-up list also accepts read-only access tokens.
func canIssuePancakeRefund(c *gin.Context) bool {
	identity, ok := middleware.GetSessionAuthIdentity(c)
	return ok && identity.UserID == c.GetInt("id") && c.GetInt("role") >= common.RoleAdminUser && !c.GetBool("use_access_token")
}

// IssuePancakeRefund takes the recipient and payment from the stored order.
// The audit event records initiation, not confirmation by the payment channel.
func IssuePancakeRefund(c *gin.Context) {
	if !canIssuePancakeRefund(c) {
		common.ApiErrorT(c, "Unauthorized, insufficient privileges")
		return
	}
	var req pancakeRefundRequest
	if c.ShouldBindJSON(&req) != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	order, err := model.IssuePancakeRefund(c.GetInt("id"), model.GetTopUpByTradeNo(req.TradeNo), req.Reason, req.Offer)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	recordManageAuditFor(c, order.UserId, "user.topup_refund_issue", map[string]any{
		"order_id": order.Id, "amount": order.Refund.Amount, "currency": order.Currency,
		"quota": order.Refund.Quota, "reference": order.Refund.Reference,
	})
	respondPancakeRefund(c, order)
}

// An approved refund is submitted only by the transaction that won the review.
func ReviewPancakeRefund(c *gin.Context) {
	var req struct {
		TradeNo   string `json:"trade_no" binding:"required"`
		Reference string `json:"reference" binding:"required"`
		Decision  string `json:"decision" binding:"required"`
		Reason    string `json:"reason"`
	}
	if c.ShouldBindJSON(&req) != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	order := model.GetTopUpByTradeNo(req.TradeNo)
	if order == nil {
		common.ApiError(c, model.ErrRefundChanged)
		return
	}
	order, err := model.ReviewPancakeRefund(c.GetInt("id"), order, req.Reference, req.Decision, req.Reason)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	respondPancakeRefund(c, order)
}

func respondPancakeRefund(c *gin.Context, order *model.TopUp) {
	if order.Refund.State == model.RefundProcessing {
		// The hold has committed. Closing the dialog must not cancel dispatch.
		ctx, cancel := context.WithTimeout(context.WithoutCancel(c.Request.Context()), 15*time.Second)
		defer cancel()
		result, err := service.SubmitPancakeRefund(ctx, order)
		if err != nil {
			common.ApiError(c, err)
			return
		}
		order = result
	}
	common.ApiSuccess(c, order.Refund)
}

// SyncPancakeRefund lets staff reconcile a missing callback against provider data.
func SyncPancakeRefund(c *gin.Context) {
	var req struct {
		TradeNo   string `json:"trade_no" binding:"required"`
		Reference string `json:"reference" binding:"required"`
	}
	if c.ShouldBindJSON(&req) != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	order := model.GetTopUpByTradeNo(req.TradeNo)
	if order == nil || order.Refund.Reference != req.Reference {
		common.ApiError(c, model.ErrRefundChanged)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
	defer cancel()
	result, err := service.SyncPancakeRefund(ctx, order)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, result.Refund)
}
