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
import { describe, expect, test, vi } from 'vitest'

import { OAUTH_IFRAME_CALLBACK_MESSAGE } from '../../constants'
import type { SystemStatus } from '../../types'
import {
  getEmbeddedAuthorizationProvider,
  isOAuthCallbackHeld,
  isOAuthIframeCapableProvider,
  postOAuthIframeCallback,
  readOAuthIframeCallback,
  resolveOAuthIframeUrl,
} from '../oauth-iframe'

const origin = 'https://new-api.example'
const enabledStatus: SystemStatus = {
  oidc_enabled: true,
  custom_oauth_providers: [
    {
      id: 1,
      name: 'Acme SSO',
      slug: 'acme-sso',
      client_id: 'client',
      icon: '',
      scopes: 'openid',
      authorization_endpoint: 'https://acme-sso.example/authorize',
    },
  ],
}

function callbackTarget(overrides: Partial<Window> = {}) {
  const parent = { postMessage: vi.fn() }
  const target = {
    parent,
    opener: null,
    location: { origin },
    ...overrides,
  } as unknown as Window
  return { target, parent }
}

const handoff = {
  provider: 'oidc',
  code: 'the-code',
  state: 'the-state',
  error: undefined,
  errorDescription: undefined,
}

function messageEvent(
  data: unknown,
  overrides: { origin?: string; source?: unknown } = {}
) {
  const source = {}
  return {
    event: {
      origin: overrides.origin ?? origin,
      source: overrides.source === undefined ? source : overrides.source,
      data,
    } as unknown as MessageEvent,
    source,
  }
}

describe('postOAuthIframeCallback', () => {
  test('frames post the result to the parent on their own origin', () => {
    const { target, parent } = callbackTarget()
    expect(postOAuthIframeCallback(handoff, target, enabledStatus)).toBe(true)
    expect(parent.postMessage).toHaveBeenCalledWith(
      { type: OAUTH_IFRAME_CALLBACK_MESSAGE, ...handoff },
      origin
    )
  })

  test('the top-level callback page never posts to a parent', () => {
    const { target, parent } = callbackTarget()
    Object.assign(target, { parent: target })
    expect(postOAuthIframeCallback(handoff, target, enabledStatus)).toBe(false)
    expect(parent.postMessage).not.toHaveBeenCalled()
  })

  test('a bind or verify popup keeps its opener-only protocol', () => {
    const { target, parent } = callbackTarget({ opener: {} as Window })
    expect(postOAuthIframeCallback(handoff, target, enabledStatus)).toBe(false)
    expect(parent.postMessage).not.toHaveBeenCalled()
  })

  test('providers that are never embedded stay on the top-level path', () => {
    for (const provider of ['github', 'discord', 'linuxdo', 'telegram']) {
      const { target, parent } = callbackTarget()
      expect(
        postOAuthIframeCallback({ ...handoff, provider }, target, enabledStatus)
      ).toBe(false)
      expect(parent.postMessage).not.toHaveBeenCalled()
    }
  })

  test('a configured custom provider slug is iframe-capable', () => {
    const { target } = callbackTarget()
    expect(
      postOAuthIframeCallback(
        { ...handoff, provider: 'acme-sso' },
        target,
        enabledStatus
      )
    ).toBe(true)
    expect(isOAuthIframeCapableProvider('acme-sso', enabledStatus)).toBe(true)
  })

  test('an unknown slug stays on the top-level callback path', () => {
    const { target, parent } = callbackTarget()
    expect(
      postOAuthIframeCallback(
        { ...handoff, provider: 'unknown' },
        target,
        enabledStatus
      )
    ).toBe(false)
    expect(parent.postMessage).not.toHaveBeenCalled()
  })
})

test('a posted handoff round-trips into the reader the parent uses', () => {
  const { target, parent } = callbackTarget()
  const source = {}
  expect(
    postOAuthIframeCallback(
      { ...handoff, error: 'access_denied', errorDescription: 'Denied' },
      target,
      enabledStatus
    )
  ).toBe(true)

  const [data, targetOrigin] = parent.postMessage.mock.calls[0] as [
    unknown,
    string,
  ]
  expect(targetOrigin).toBe(origin)
  expect(
    readOAuthIframeCallback(
      { origin: targetOrigin, source, data },
      { provider: 'oidc', state: 'the-state', source },
      origin
    )
  ).toEqual({
    provider: 'oidc',
    state: 'the-state',
    code: 'the-code',
    error: 'access_denied',
    errorDescription: 'Denied',
  })
})

describe('readOAuthIframeCallback', () => {
  const expected = { provider: 'oidc', state: 'the-state' }

  test('accepts a message from the frame of the current authorization', () => {
    const { event, source } = messageEvent({
      type: OAUTH_IFRAME_CALLBACK_MESSAGE,
      provider: 'oidc',
      code: 'the-code',
      state: 'the-state',
    })
    expect(
      readOAuthIframeCallback(event, { ...expected, source }, origin)
    ).toEqual({
      provider: 'oidc',
      state: 'the-state',
      code: 'the-code',
      error: undefined,
      errorDescription: undefined,
    })
  })

  test('rejects a message from another origin', () => {
    const { event, source } = messageEvent(
      { type: OAUTH_IFRAME_CALLBACK_MESSAGE, ...handoff },
      { origin: 'https://evil.example' }
    )
    expect(
      readOAuthIframeCallback(event, { ...expected, source }, origin)
    ).toBeNull()
  })

  test('rejects a message from a window other than the iframe', () => {
    const { event } = messageEvent({
      type: OAUTH_IFRAME_CALLBACK_MESSAGE,
      ...handoff,
    })
    expect(
      readOAuthIframeCallback(event, { ...expected, source: {} }, origin)
    ).toBeNull()
  })

  test('rejects another state, provider or message type', () => {
    const source = {}
    for (const data of [
      { type: OAUTH_IFRAME_CALLBACK_MESSAGE, ...handoff, state: 'other-state' },
      { type: OAUTH_IFRAME_CALLBACK_MESSAGE, ...handoff, provider: 'other' },
      { type: 'oauth:popup:callback', ...handoff },
    ]) {
      const { event } = messageEvent(data, { source })
      expect(
        readOAuthIframeCallback(event, { ...expected, source }, origin)
      ).toBeNull()
    }
  })

  test('rejects a message carrying neither a code nor an error', () => {
    const { event, source } = messageEvent({
      type: OAUTH_IFRAME_CALLBACK_MESSAGE,
      provider: 'oidc',
      state: 'the-state',
    })
    expect(
      readOAuthIframeCallback(event, { ...expected, source }, origin)
    ).toBeNull()
  })

  test('rejects a non-object payload and a wrong expected state', () => {
    for (const data of [null, 'oauth:iframe:callback', 42, []]) {
      const { event, source } = messageEvent(data)
      expect(
        readOAuthIframeCallback(event, { ...expected, source }, origin)
      ).toBeNull()
    }
    const wrongState = messageEvent({
      type: OAUTH_IFRAME_CALLBACK_MESSAGE,
      ...handoff,
    })
    expect(
      readOAuthIframeCallback(
        wrongState.event,
        { ...expected, state: '', source: wrongState.source },
        origin
      )
    ).toBeNull()
  })

  test('accepts an error payload without a code', () => {
    const { event, source } = messageEvent({
      type: OAUTH_IFRAME_CALLBACK_MESSAGE,
      provider: 'oidc',
      state: 'the-state',
      error: 'access_denied',
      errorDescription: 'Denied',
    })
    expect(
      readOAuthIframeCallback(event, { ...expected, source }, origin)
    ).toMatchObject({ code: undefined, error: 'access_denied' })
  })

  test('drops non-string fields instead of trusting them', () => {
    const { event, source } = messageEvent({
      type: OAUTH_IFRAME_CALLBACK_MESSAGE,
      provider: 'oidc',
      state: 'the-state',
      error: 'access_denied',
      errorDescription: { admin: true },
    })
    expect(
      readOAuthIframeCallback(event, { ...expected, source }, origin)
    ).toEqual({
      provider: 'oidc',
      state: 'the-state',
      code: undefined,
      error: 'access_denied',
      errorDescription: undefined,
    })
  })
})

describe('isOAuthCallbackHeld', () => {
  test('a framed callback is held only until the configuration is known', () => {
    const { target } = callbackTarget()
    expect(isOAuthCallbackHeld(null, target)).toBe(true)
    expect(isOAuthCallbackHeld({ oidc_enabled: false }, target)).toBe(false)
  })

  test('a top-level callback and a bind/verify popup are never held', () => {
    const top = callbackTarget()
    Object.assign(top.target, { parent: top.target })
    expect(isOAuthCallbackHeld(null, top.target)).toBe(false)
    const popup = callbackTarget({ opener: {} as Window })
    expect(isOAuthCallbackHeld(null, popup.target)).toBe(false)
  })
})

describe('resolveOAuthIframeUrl', () => {
  const endpoint = 'https://sso.example/oauth2/authorize'

  test('accepts an http(s) URL on the authorization endpoint origin', () => {
    expect(
      resolveOAuthIframeUrl(
        'https://sso.example/oauth2/authorize?client_id=a&embed=1',
        endpoint
      )
    ).toBe('https://sso.example/oauth2/authorize?client_id=a&embed=1')
  })

  test('rejects a URL on another origin or with another scheme', () => {
    expect(
      resolveOAuthIframeUrl('https://evil.example/authorize', endpoint)
    ).toBeNull()
    expect(resolveOAuthIframeUrl('javascript:alert(1)', endpoint)).toBeNull()
    expect(resolveOAuthIframeUrl('/relative', endpoint)).toBeNull()
  })

  test('rejects credentials and a fragment on the endpoint origin itself', () => {
    expect(
      resolveOAuthIframeUrl('https://user:pass@sso.example/authorize', endpoint)
    ).toBeNull()
    expect(
      resolveOAuthIframeUrl('https://sso.example/authorize#provider', endpoint)
    ).toBeNull()
  })

  test('accepts a fragmentless URL whose path differs from the endpoint', () => {
    expect(
      resolveOAuthIframeUrl('https://sso.example/login?embed=1', endpoint)
    ).toBe('https://sso.example/login?embed=1')
  })

  test('rejects a URL that smuggles credentials or a fragment', () => {
    expect(
      resolveOAuthIframeUrl('https://user@sso.example/authorize', endpoint)
    ).toBeNull()
    expect(
      resolveOAuthIframeUrl('https://sso.example/authorize#x', endpoint)
    ).toBeNull()
  })
})

describe('getEmbeddedAuthorizationProvider', () => {
  const oidc = {
    oidc_enabled: true,
    oidc_authorization_endpoint: 'https://sso.example/authorize',
    oidc_client_id: 'id',
    oidc_display_name: 'Moments Auth',
  }
  const custom = (slug: string) => ({
    id: 1,
    name: slug,
    slug,
    icon: '',
    client_id: 'id',
    authorization_endpoint: `https://${slug}.example/authorize`,
    scopes: 'openid',
  })

  test('a lone built-in OIDC provider is the embedded provider', () => {
    expect(getEmbeddedAuthorizationProvider(oidc)).toEqual({
      slug: 'oidc',
      label: 'Moments Auth',
      authorizationEndpoint: 'https://sso.example/authorize',
      clientId: 'id',
      scopes: undefined,
    })
  })

  test('a lone custom provider is the embedded provider', () => {
    expect(
      getEmbeddedAuthorizationProvider({
        custom_oauth_providers: [custom('acme')],
      })?.slug
    ).toBe('acme')
  })

  test('built-in plus custom is more than one, so nothing is embedded', () => {
    expect(
      getEmbeddedAuthorizationProvider({
        ...oidc,
        custom_oauth_providers: [custom('acme')],
      })
    ).toBeNull()
  })

  test('other built-in providers do not count', () => {
    expect(
      getEmbeddedAuthorizationProvider({
        ...oidc,
        github_oauth: true,
        discord_oauth: true,
        linuxdo_oauth: true,
        telegram_oauth: true,
        wechat_login: true,
      })?.slug
    ).toBe('oidc')
  })

  test('no OIDC-style provider means nothing is embedded', () => {
    expect(getEmbeddedAuthorizationProvider({ github_oauth: true })).toBeNull()
    expect(getEmbeddedAuthorizationProvider(null)).toBeNull()
  })
})
