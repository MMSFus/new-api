package service

import (
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"gorm.io/gorm"
)

const LoginVerificationTTL = 5 * time.Minute

type LoginChallenge struct {
	Step                      int                        `json:"step,omitempty"`
	RequireVerification       bool                       `json:"require_verification"`
	PasswordEncryptionEnabled bool                       `json:"password_encryption_enabled,omitempty"`
	FlowToken                 string                     `json:"flow_token"`
	ExpiresAt                 int64                      `json:"expires_at"`
	Methods                   []VerificationMethodOption `json:"methods"`
}

// LegacyGitHubMigration is a GitHub binding rewrite from the stored login name
// to the numeric account ID. On the login path it waits for the login
// verification and is written in the transaction that issues the session.
type LegacyGitHubMigration struct {
	GitHubID string
	LegacyID string
}

// loginFlowPayload stays comparable; completion compares it with the bound copy.
type loginFlowPayload struct {
	FirstMethod string `json:"first_method,omitempty"`
	AuthVersion int64  `json:"auth_version"`
	LoginMethod string `json:"login_method"`
	// The GitHub binding rewrite waiting for this verification, if any.
	PendingGitHubID       string `json:"pending_github_id,omitempty"`
	PendingGitHubLegacyID string `json:"pending_github_legacy_id,omitempty"`
}

// LoginVerification is server-owned state read from a primary-authenticated flow.
// It is never constructed from a user ID or an authentication claim in a request.
type LoginVerification struct {
	Flow    *model.AuthFlow
	State   *model.UserVerificationState
	payload loginFlowPayload
}

func StartLoginVerification(user *model.User, loginMethod string, migration *LegacyGitHubMigration) (*LoginChallenge, error) {
	if user == nil || user.Id <= 0 || user.AuthVersion <= 0 || loginMethod == "" {
		return nil, model.ErrAuthFlowInvalid
	}
	state, err := model.GetUserVerificationState(user.Id)
	if err != nil {
		return nil, err
	}
	if state.Status != common.UserStatusEnabled || state.AuthVersion != user.AuthVersion {
		return nil, model.ErrUserSessionInactive
	}
	methods, next, err := verificationSteps(VerificationScopeLogin, *state)
	if err != nil || len(methods) == 0 {
		if err == nil && migration != nil {
			// The rewrite is written only after a verification, so a login that
			// no longer requires one cannot carry it.
			return nil, ErrVerificationUnavailable
		}
		return nil, err
	}
	payload := loginFlowPayload{AuthVersion: state.AuthVersion, LoginMethod: loginMethod}
	step := 0
	if len(next) > 0 {
		step = 1
	}
	// A verified discoverable credential can count as the first step only when
	// the order permits it. Otherwise request a fresh assertion after the password.
	if loginMethod == VerificationMethodPasskey {
		if len(next) == 0 {
			return nil, nil
		}
		if state.SecondaryMode == model.SecondaryFactorFirst {
			if err := requireAvailableMethod(methods, VerificationMethodPasskey); err != nil {
				return nil, err
			}
			payload.FirstMethod = VerificationMethodPasskey
			methods = next
			step = 2
		}
	}
	available := false
	for _, method := range methods {
		available = available || method.Available
	}
	if !available {
		return nil, ErrVerificationUnavailable
	}
	if migration != nil {
		payload.PendingGitHubID, payload.PendingGitHubLegacyID = migration.GitHubID, migration.LegacyID
	}
	encoded, err := common.Marshal(payload)
	if err != nil {
		return nil, err
	}
	expiresAt := time.Now().Add(LoginVerificationTTL)
	token, _, err := model.CreateAuthFlow(model.AuthFlowCreate{
		Purpose: model.AuthFlowPurposeLoginVerification, UserId: user.Id,
		Payload: string(encoded), ExpiresAt: expiresAt,
	})
	if err != nil {
		return nil, err
	}
	return &LoginChallenge{Step: step, RequireVerification: true, FlowToken: token, ExpiresAt: expiresAt.Unix(), Methods: methods,
		PasswordEncryptionEnabled: state.HasSecondaryPassword && common.PasswordLoginEncryptionEnabled}, nil
}

func RequireLoginVerification(token, method string) (*LoginVerification, error) {
	flow, err := model.GetAuthFlow(token, model.AuthFlowMatch{Purpose: model.AuthFlowPurposeLoginVerification})
	if err != nil {
		return nil, err
	}
	var payload loginFlowPayload
	if err := common.UnmarshalJsonStr(flow.Payload, &payload); err != nil || payload.AuthVersion <= 0 || payload.LoginMethod == "" {
		return nil, model.ErrAuthFlowInvalid
	}
	state, err := model.GetUserVerificationState(flow.UserId)
	if err != nil {
		return nil, err
	}
	if state.Status != common.UserStatusEnabled || state.AuthVersion != payload.AuthVersion {
		return nil, model.ErrUserSessionInactive
	}
	if _, err := loginStep(state, payload.FirstMethod, method); err != nil {
		return nil, err
	}
	return &LoginVerification{Flow: flow, State: state, payload: payload}, nil
}

// loginStep returns the methods still required after this ceremony.
func loginStep(state *model.UserVerificationState, previous, method string) ([]VerificationMethodOption, error) {
	first, second, err := verificationSteps(VerificationScopeLogin, *state)
	if err != nil {
		return nil, err
	}
	if previous != "" {
		if err := requireAvailableMethod(first, previous); err != nil {
			return nil, err
		}
		return nil, requireAvailableMethod(second, method)
	}
	return second, requireAvailableMethod(first, method)
}

type LoginVerificationResult struct {
	Next      *LoginChallenge
	Bundle    *AuthBundle
	Migration *LegacyGitHubMigration
}

// VerifyLoginSecondaryPassword accepts only a pending primary-authenticated flow.
func VerifyLoginSecondaryPassword(token string, input VerificationInput, ip, userAgent string) (*LoginVerificationResult, error) {
	verification, err := RequireLoginVerification(token, VerificationMethodSecondaryPassword)
	if err != nil {
		return nil, err
	}
	if err := verifySecondaryPassword(verification.State.UserID, verification.State.AuthVersion, input); err != nil {
		return nil, err
	}
	return CompleteLoginVerification(token, verification, VerificationMethodSecondaryPassword, ip, userAgent)
}

func VerifyLoginCode(token, code, ip, userAgent string) (*LoginVerificationResult, error) {
	verification, err := RequireLoginVerification(token, VerificationMethodTwoFA)
	if err != nil {
		return nil, err
	}
	twoFA, err := model.GetTwoFAByUserId(verification.State.UserID)
	if err != nil {
		return nil, err
	}
	if err := VerifyTwoFactorCode(twoFA, code); err != nil {
		return nil, err
	}
	return CompleteLoginVerification(token, verification, VerificationMethodTwoFA, ip, userAgent)
}

// CompleteLoginVerification must only run after a concrete factor ceremony.
// Recheck the bound version and method while consuming the flow and creating the
// session atomically; a different request cannot reuse this authorization. The
// returned migration is non-nil when the flow's pending GitHub binding rewrite
// was written together with the session.
func CompleteLoginVerification(token string, verification *LoginVerification, method, ip, userAgent string) (*LoginVerificationResult, error) {
	if verification == nil || verification.Flow == nil || verification.State == nil {
		return nil, model.ErrAuthFlowInvalid
	}
	remaining, err := loginStep(verification.State, verification.payload.FirstMethod, method)
	if err != nil {
		return nil, err
	}
	if len(remaining) > 0 {
		payload := verification.payload
		payload.FirstMethod = method
		encoded, err := common.Marshal(payload)
		if err != nil {
			return nil, err
		}
		next, err := model.AdvanceLoginFlow(token, verification.Flow, string(encoded))
		if err != nil {
			return nil, err
		}
		return &LoginVerificationResult{Next: &LoginChallenge{Step: 2, RequireVerification: true, FlowToken: next, ExpiresAt: verification.Flow.ExpiresAt.Unix(), Methods: remaining, PasswordEncryptionEnabled: common.PasswordLoginEncryptionEnabled}}, nil
	}
	session, refreshSecret, err := newLoginSession(verification.State.UserID, verification.payload.AuthVersion, verification.payload.LoginMethod, ip, userAgent)
	if err != nil {
		return nil, err
	}
	var migration *LegacyGitHubMigration
	if err := model.CreateUserSessionFromLoginFlow(token, session, func(tx *gorm.DB, flow *model.AuthFlow, state *model.UserVerificationState) error {
		var payload loginFlowPayload
		if flow.Id != verification.Flow.Id || common.UnmarshalJsonStr(flow.Payload, &payload) != nil || payload != verification.payload {
			return model.ErrAuthFlowInvalid
		}
		remaining, err := loginStep(state, payload.FirstMethod, method)
		if len(remaining) > 0 {
			return ErrProofMethod
		}
		if err != nil {
			return err
		}
		if payload.PendingGitHubID == "" {
			return nil
		}
		// A binding that was relinked while the challenge was open is left as it
		// is and the login continues without the rewrite.
		written, err := model.MigrateLegacyGitHubBindingWithTx(tx, state.UserID, payload.PendingGitHubLegacyID, payload.PendingGitHubID)
		if err != nil {
			return err
		}
		if written {
			migration = &LegacyGitHubMigration{GitHubID: payload.PendingGitHubID, LegacyID: payload.PendingGitHubLegacyID}
		}
		return nil
	}); err != nil {
		return nil, err
	}
	bundle, err := issueAuthBundle(session, session.SID+"."+refreshSecret, true)
	if err != nil {
		_, _ = model.RevokeUserSession(session.UserID, session.SID, "token_issue_failed")
		return nil, err
	}
	return &LoginVerificationResult{Bundle: bundle, Migration: migration}, nil
}
