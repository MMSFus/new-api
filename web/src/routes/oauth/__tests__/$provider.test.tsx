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
import { render, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'

import { rememberOAuthLoginRedirect } from '@/features/auth/lib/oauth-callback-mode'
import type {
  CustomOAuthProviderInfo,
  SystemStatus,
} from '@/features/auth/types'

import { Route } from '../$provider'

const acmeSso: CustomOAuthProviderInfo = {
  id: 1,
  name: 'Acme',
  slug: 'acme-sso',
  icon: '',
  client_id: 'acme-client',
  authorization_endpoint: 'https://acme.example/authorize',
  scopes: 'openid',
}

function renderCallback() {
  const Callback = Route.options.component
  expect(Callback).toBeTypeOf('function')
  if (!Callback) throw new Error('OAuth callback route has no component')
  return render(<Callback />)
}

const mocks = vi.hoisted(() => ({
  parentPost: vi.fn(),
  exchange: vi.fn(),
  navigate: vi.fn(),
  provider: 'oidc',
  framed: false,
  /** `null` while `/api/status` has not answered yet. */
  status: null as SystemStatus | null,
  handleLoginResult: vi.fn(),
  toastError: vi.fn(),
  /** Re-render the route when `/api/status` answers, as `useStatus` does. */
  statusListeners: new Set<() => void>(),
}))

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: object) => ({ options }),
  useNavigate: () => mocks.navigate,
  useParams: () => ({ provider: mocks.provider }),
  useSearch: () => ({ code: 'the-code', state: 'the-state' }),
}))
// `useStatus` re-renders the route when `/api/status` answers.
vi.mock('@/hooks/use-status', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    useStatus: () => ({
      status: useSyncExternalStore(
        (listener: () => void) => {
          mocks.statusListeners.add(listener)
          return () => mocks.statusListeners.delete(listener)
        },
        () => mocks.status
      ),
      loading: mocks.status === null,
      error: null,
    }),
  }
})

/** Replace the `/api/status` answer the route reads. */
function answerStatus(status: SystemStatus | null) {
  mocks.status = status
  for (const listener of mocks.statusListeners) listener()
}

vi.mock('@/features/auth/hooks/use-auth-redirect', () => ({
  useAuthRedirect: () => ({ handleLoginResult: mocks.handleLoginResult }),
}))
vi.mock('@/lib/api', () => ({
  api: { get: mocks.exchange },
}))
vi.mock('@/features/auth/components/oauth-callback-screen', () => ({
  OAuthCallbackScreen: () => null,
}))
vi.mock('sonner', () => ({
  toast: { error: mocks.toastError, success: vi.fn() },
}))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.provider = 'oidc'
  mocks.framed = false
  mocks.status = { oidc_enabled: true }
  mocks.handleLoginResult.mockResolvedValue(true)
  mocks.exchange.mockResolvedValue({
    data: { success: true, data: { id: 1 }, message: '' },
  })
  vi.spyOn(window, 'parent', 'get').mockImplementation(() =>
    mocks.framed
      ? ({ postMessage: mocks.parentPost } as unknown as Window)
      : window
  )
})

it('posts a configured OIDC callback to its parent without exchanging it', async () => {
  mocks.framed = true
  renderCallback()

  await waitFor(() => expect(mocks.parentPost).toHaveBeenCalledOnce())
  expect(mocks.parentPost).toHaveBeenCalledWith(
    {
      type: 'oauth:iframe:callback',
      provider: 'oidc',
      code: 'the-code',
      state: 'the-state',
      error: undefined,
      errorDescription: undefined,
    },
    window.location.origin
  )
  expect(mocks.exchange).not.toHaveBeenCalled()
})

it('keeps an unknown provider on the ordinary callback exchange', async () => {
  mocks.framed = true
  mocks.provider = 'unknown'
  renderCallback()

  await waitFor(() => expect(mocks.exchange).toHaveBeenCalledOnce())
  expect(mocks.exchange).toHaveBeenCalledWith(
    '/api/oauth/unknown',
    expect.objectContaining({
      params: expect.objectContaining({ code: 'the-code', state: 'the-state' }),
    })
  )
  expect(mocks.parentPost).not.toHaveBeenCalled()
})

it('keeps a top-level OIDC callback on the ordinary exchange', async () => {
  renderCallback()

  await waitFor(() => expect(mocks.exchange).toHaveBeenCalledOnce())
  expect(mocks.parentPost).not.toHaveBeenCalled()
})

/** Flush the promise jobs the callback effect schedules. */
async function settle() {
  await Promise.resolve()
  await Promise.resolve()
}

it('holds a framed callback while the provider configuration is unknown', async () => {
  mocks.framed = true
  mocks.status = null
  renderCallback()
  await settle()

  // Not yet known to be embeddable: neither handed to the parent nor exchanged.
  expect(mocks.parentPost).not.toHaveBeenCalled()
  expect(mocks.exchange).not.toHaveBeenCalled()
  expect(mocks.handleLoginResult).not.toHaveBeenCalled()
  expect(mocks.navigate).not.toHaveBeenCalled()
  expect(mocks.toastError).not.toHaveBeenCalled()

  // Once the configuration says the provider can be embedded, exactly one
  // handoff follows and still no exchange happens here.
  answerStatus({ oidc_enabled: true })
  await waitFor(() => expect(mocks.parentPost).toHaveBeenCalledOnce())
  await settle()
  expect(mocks.parentPost).toHaveBeenCalledOnce()
  expect(mocks.exchange).not.toHaveBeenCalled()
  expect(mocks.navigate).not.toHaveBeenCalled()
})

it('exchanges a framed callback of a provider that cannot be embedded once the configuration is known', async () => {
  mocks.framed = true
  mocks.status = null
  mocks.provider = 'acme-sso'
  renderCallback()
  await settle()
  expect(mocks.exchange).not.toHaveBeenCalled()

  answerStatus({
    custom_oauth_providers: [acmeSso],
  })
  await waitFor(() => expect(mocks.parentPost).toHaveBeenCalledOnce())
  expect(mocks.exchange).not.toHaveBeenCalled()
})

it('does not hold a top-level callback while the configuration is unknown', async () => {
  mocks.status = null
  renderCallback()

  await waitFor(() => expect(mocks.exchange).toHaveBeenCalledOnce())
  expect(mocks.parentPost).not.toHaveBeenCalled()
})

it('does not hold an unknown framed provider once the configuration is known', async () => {
  mocks.framed = true
  mocks.status = null
  mocks.provider = 'unknown'
  renderCallback()
  await settle()
  expect(mocks.exchange).not.toHaveBeenCalled()

  answerStatus({ oidc_enabled: true })
  await waitFor(() => expect(mocks.exchange).toHaveBeenCalledOnce())
  expect(mocks.parentPost).not.toHaveBeenCalled()
})

it('returns an OIDC email conflict to sign-in with a safe destination and no personal data', async () => {
  rememberOAuthLoginRedirect('the-state', '/console/keys')
  mocks.exchange.mockResolvedValueOnce({
    data: {
      success: false,
      message_key: 'Email address is already in use',
      message: 'Email address is already in use',
    },
  })
  renderCallback()
  await waitFor(() =>
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: '/sign-in',
      search: { notice: 'email-in-use', redirect: '/console/keys' },
      replace: true,
    })
  )
  expect(mocks.handleLoginResult).not.toHaveBeenCalled()
  expect(mocks.toastError).not.toHaveBeenCalled()
})
