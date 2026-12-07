/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { OAUTH_IFRAME_CALLBACK_MESSAGE } from '../constants'
import type { SystemStatus } from '../types'

/** The provider an embedded authorization iframe is driving. */
export interface EmbeddedOAuthProvider {
  /** `oidc` or a custom provider slug; also the callback route segment. */
  slug: string
  label: string
  authorizationEndpoint: string
  clientId: string
  scopes?: string
}

/** Message posted by the New API callback page back to the embedding parent. */
export interface OAuthIframeCallbackMessage {
  type: typeof OAUTH_IFRAME_CALLBACK_MESSAGE
  provider: string
  code?: string
  state: string
  error?: string
  errorDescription?: string
}

/** A callback accepted for the current authorization, with all fields string-typed. */
export interface OAuthIframeCallback {
  provider: string
  state: string
  code?: string
  error?: string
  errorDescription?: string
}

/**
 * Post the OAuth callback result to the embedding parent.
 *
 * Only the New API callback page calls this, and only when it is framed
 * (`window.parent !== window`) and was not opened as a bind/verify popup
 * (`window.opener` is null). The target origin is pinned to the callback
 * page's own origin so a cross-origin ancestor can never read the code.
 */
export function postOAuthIframeCallback(
  message: Omit<OAuthIframeCallbackMessage, 'type'>,
  target: Pick<Window, 'parent' | 'opener' | 'location'>,
  status: SystemStatus | null
): boolean {
  // Unknown slugs and other built-ins keep the ordinary top-level callback.
  if (!isOAuthIframeCapableProvider(message.provider, status)) return false
  if (target.parent === target) return false
  if (target.opener) return false
  target.parent.postMessage(
    { type: OAUTH_IFRAME_CALLBACK_MESSAGE, ...message },
    target.location.origin
  )
  return true
}

/**
 * Decide whether a callback page may act before the provider configuration is
 * known.
 *
 * A framed callback without a popup opener can only be an embedded login or an
 * unknown provider, and the two are told apart by `status`. Until it arrives
 * the callback is held, because treating it as an ordinary login would exchange
 * the code here and again in the embedding page. A top-level callback and a
 * bind/verify popup are unaffected: they never hand a result to a parent.
 */
export function isOAuthCallbackHeld(
  status: SystemStatus | null,
  target: Pick<Window, 'parent' | 'opener'>
): boolean {
  return status === null && target.parent !== target && !target.opener
}

/** Shape of the `message` events the parent inspects. */
export interface OAuthIframeMessageEvent {
  origin: string
  source: unknown
  data: unknown
}

/**
 * Validate a `message` event against the authorization the iframe started.
 *
 * Every check is required: same origin as the parent, sent from the iframe
 * window we created, carrying the iframe message type, for the provider and
 * the exact AuthFlow state this page issued. A forged or stale message fails
 * at least one of them.
 */
export function readOAuthIframeCallback(
  event: OAuthIframeMessageEvent,
  expected: { source: unknown; provider: string; state: string },
  ownOrigin: string
): OAuthIframeCallback | null {
  if (event.origin !== ownOrigin) return null
  if (!expected.state || event.source !== expected.source) return null
  const data = event.data as Partial<OAuthIframeCallbackMessage> | null
  if (
    !data ||
    typeof data !== 'object' ||
    data.type !== OAUTH_IFRAME_CALLBACK_MESSAGE ||
    data.provider !== expected.provider ||
    data.state !== expected.state
  ) {
    return null
  }
  const code = typeof data.code === 'string' ? data.code : undefined
  const error = typeof data.error === 'string' ? data.error : undefined
  if (code === undefined && error === undefined) return null
  return {
    provider: expected.provider,
    state: expected.state,
    code,
    error,
    errorDescription:
      typeof data.errorDescription === 'string'
        ? data.errorDescription
        : undefined,
  }
}

/**
 * Resolve an authorization URL before it is ever handed to an iframe `src`.
 *
 * The URL must be absolute http(s) and sit on the same origin as the
 * configured authorization endpoint. Anything else (javascript:, data:, a
 * relative path, or an origin swapped in transit) is rejected so the frame
 * only ever navigates to the provider the administrator configured.
 */
export function resolveOAuthIframeUrl(
  authorizationUrl: string,
  authorizationEndpoint: string
): string | null {
  let url: URL
  let endpoint: URL
  try {
    url = new URL(authorizationUrl)
    endpoint = new URL(authorizationEndpoint)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  if (url.username || url.password || url.hash) return null
  return url.origin === endpoint.origin ? url.toString() : null
}

/**
 * The one OIDC-style provider that should open inline, or null.
 *
 * Only the built-in OIDC provider and custom OAuth providers count; GitHub,
 * Discord, LinuxDO, Telegram and WeChat always stay ordinary buttons. With no
 * such provider, or more than one, callers show quick buttons instead.
 *
 * A provider whose endpoint or client id is missing is still counted, so a
 * half-configured provider is not silently turned into "exactly one" of
 * another kind; it is returned and the embedding layer reports it.
 */
export function getEmbeddedAuthorizationProvider(
  status: SystemStatus | null | undefined
): EmbeddedOAuthProvider | null {
  const providers: EmbeddedOAuthProvider[] = []
  if (status?.oidc_enabled) {
    providers.push({
      slug: 'oidc',
      label: status.oidc_display_name?.trim() || 'OIDC',
      authorizationEndpoint: status.oidc_authorization_endpoint ?? '',
      clientId: status.oidc_client_id ?? '',
    })
  }
  for (const provider of status?.custom_oauth_providers ?? []) {
    providers.push({
      slug: provider.slug,
      label: provider.name,
      authorizationEndpoint: provider.authorization_endpoint ?? '',
      clientId: provider.client_id ?? '',
      scopes: provider.scopes,
    })
  }
  return providers.length === 1 ? providers[0] : null
}

/** True when the provider has everything an authorization request needs. */
export function isEmbeddedAuthorizationConfigured(
  provider: EmbeddedOAuthProvider
): boolean {
  return Boolean(provider.authorizationEndpoint && provider.clientId)
}

/**
 * Whether a login callback may be handed to an embedding parent.
 *
 * Only OIDC and a configured custom provider may be embedded. An unknown slug
 * retains the ordinary callback path instead of being swallowed by an iframe
 * that was opened for something else.
 */
export function isOAuthIframeCapableProvider(
  provider: string,
  status: SystemStatus | null
): boolean {
  if (provider === 'oidc') return status?.oidc_enabled === true
  return (
    status?.custom_oauth_providers?.some(
      (candidate) => candidate.slug === provider
    ) === true
  )
}
