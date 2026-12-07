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
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'

import type * as OAuthCompletionModule from '@/features/auth/hooks/use-embedded-oauth-completion'
import { AuthOperationError } from '@/lib/secure-verification'

import { OAuthProviders } from '../oauth-providers'

const mocks = vi.hoisted(() => ({
  status: null as Record<string, unknown> | null,
  logout: vi.fn(),
  createOAuthFlow: vi.fn(),
  exchangeOAuthCallback: vi.fn(),
  handleLoginResult: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}))

vi.mock('@/hooks/use-status', () => ({
  useStatus: () => ({ status: mocks.status, loading: false, error: null }),
}))

vi.mock('@/features/auth/api', () => ({
  logout: mocks.logout,
  createOAuthFlow: mocks.createOAuthFlow,
  exchangeOAuthCallback: mocks.exchangeOAuthCallback,
}))

vi.mock('@/features/auth/hooks/use-auth-redirect', () => ({
  useAuthRedirect: () => ({ handleLoginResult: mocks.handleLoginResult }),
}))

vi.mock('sonner', () => ({
  toast: { error: mocks.toastError, success: mocks.toastSuccess },
}))

vi.mock('@/features/auth/hooks/use-email-verification', () => ({
  useEmailVerification: () => ({
    isSending: false,
    secondsLeft: 0,
    isActive: false,
    sendCode: vi.fn(),
  }),
}))

vi.mock('@/features/auth/hooks/use-turnstile', () => ({
  useTurnstile: () => ({
    isTurnstileEnabled: false,
    turnstileSiteKey: '',
    turnstileToken: '',
    setTurnstileToken: vi.fn(),
    validateTurnstile: () => true,
  }),
}))

vi.mock('@/features/auth/hooks/use-oauth-login', async (importOriginal) => ({
  ...(await importOriginal<typeof OAuthCompletionModule>()),
  useOAuthLogin: () => ({
    isLoading: false,
    githubButtonText: 'Continue with GitHub',
    githubButtonDisabled: false,
    handleGitHubLogin: vi.fn(),
    handleDiscordLogin: vi.fn(),
    handleOIDCLogin: vi.fn(),
    handleLinuxDOLogin: vi.fn(),
    handleTelegramLogin: vi.fn(),
    handleCustomOAuthLogin: vi.fn(),
  }),
}))

const authorizationEndpoint = 'https://auth.example/authorize'

/** A promise settled from outside, typed like `Promise.withResolvers`. */
function withResolvers<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

/** Wait until the embedded authorization is mounted with its validated `src`. */
function waitForFrame() {
  return waitFor(() => {
    const iframe = document.querySelector<HTMLIFrameElement>(
      'iframe[title="Moments Auth authorization"]'
    )
    expect(iframe).not.toBeNull()
    expect(iframe?.getAttribute('src')).toBeTruthy()
    return iframe as HTMLIFrameElement
  })
}

/** Deliver the callback the frame would post, as a real `message` event. */
function postFrameMessage(iframe: HTMLIFrameElement, state: string) {
  const event = new MessageEvent('message', {
    origin: window.location.origin,
    data: {
      type: 'oauth:iframe:callback',
      provider: 'oidc',
      code: 'the-code',
      state,
    },
  })
  Object.defineProperty(event, 'source', {
    value: iframe.contentWindow,
    configurable: true,
  })
  window.dispatchEvent(event)
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.status = {
    oidc_enabled: true,
    oidc_display_name: 'Moments Auth',
    oidc_client_id: 'client-id',
    oidc_authorization_endpoint: authorizationEndpoint,
  }
  mocks.logout.mockResolvedValue({ success: true })
  mocks.createOAuthFlow.mockResolvedValue('flow-state')
  mocks.exchangeOAuthCallback.mockResolvedValue({ success: true, message: '' })
  mocks.handleLoginResult.mockResolvedValue(true)
})

it('shows a failure instead of a dead frame when finishing the sign-in is rejected, and can be retried', async () => {
  const unhandled: unknown[] = []
  const onUnhandled = (event: PromiseRejectionEvent) => {
    unhandled.push(event.reason)
  }
  window.addEventListener('unhandledrejection', onUnhandled)
  mocks.handleLoginResult.mockRejectedValueOnce(new Error('navigation failed'))
  render(<OAuthProviders status={mocks.status} />)
  const first = await waitForFrame()
  mocks.createOAuthFlow.mockResolvedValueOnce('retry-state')

  postFrameMessage(first, 'flow-state')

  const alert = await screen.findByRole('alert')
  expect(alert).toHaveTextContent('OAuth failed')
  expect(alert).toHaveTextContent('navigation failed')
  expect(mocks.exchangeOAuthCallback).toHaveBeenCalledOnce()
  expect(mocks.toastSuccess).not.toHaveBeenCalled()

  // The retry starts a new authorization with a new state.
  await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }))
  const second = await waitForFrame()
  expect(
    new URL(second.getAttribute('src') ?? '').searchParams.get('state')
  ).toBe('retry-state')
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()

  // The failed attempt's callback is no longer accepted; the new one is.
  postFrameMessage(second, 'flow-state')
  postFrameMessage(second, 'retry-state')
  await waitFor(() => expect(mocks.handleLoginResult).toHaveBeenCalledTimes(2))
  expect(mocks.exchangeOAuthCallback).toHaveBeenCalledTimes(2)
  expect(mocks.exchangeOAuthCallback).toHaveBeenLastCalledWith('oidc', {
    code: 'the-code',
    state: 'retry-state',
  })

  window.removeEventListener('unhandledrejection', onUnhandled)
  expect(unhandled).toEqual([])
})

it('invalidates the old frame callback when the authorization restarts', async () => {
  const { rerender } = render(<OAuthProviders status={mocks.status} />)
  const first = await waitForFrame()
  mocks.createOAuthFlow.mockResolvedValueOnce('replacement-state')
  rerender(<OAuthProviders key='replacement' status={mocks.status} />)
  const second = await waitForFrame()
  expect(second).not.toBe(first)

  await act(async () => {
    postFrameMessage(first, 'flow-state')
    postFrameMessage(second, 'replacement-state')
  })
  await waitFor(() => expect(mocks.handleLoginResult).toHaveBeenCalledOnce())
  expect(mocks.exchangeOAuthCallback).toHaveBeenCalledExactlyOnceWith('oidc', {
    code: 'the-code',
    state: 'replacement-state',
  })
})

it('keeps the frame usable when a provider error is reported', async () => {
  render(<OAuthProviders status={mocks.status} />)
  const iframe = await waitForFrame()

  const event = new MessageEvent('message', {
    origin: window.location.origin,
    data: {
      type: 'oauth:iframe:callback',
      provider: 'oidc',
      state: 'flow-state',
      error: 'access_denied',
      errorDescription: 'Denied by policy',
    },
  })
  Object.defineProperty(event, 'source', {
    value: iframe.contentWindow,
    configurable: true,
  })
  window.dispatchEvent(event)

  expect(await screen.findByRole('alert')).toHaveTextContent('OAuth failed')
  expect(mocks.toastError).toHaveBeenCalledWith('Denied by policy')
  expect(mocks.exchangeOAuthCallback).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
})

it('exchanges the callback once when the same message is delivered twice', async () => {
  mocks.handleLoginResult.mockResolvedValue(true)
  render(<OAuthProviders status={mocks.status} />)
  const iframe = await waitForFrame()

  postFrameMessage(iframe, 'flow-state')
  postFrameMessage(iframe, 'flow-state')
  await waitFor(() => expect(mocks.handleLoginResult).toHaveBeenCalledOnce())

  expect(mocks.exchangeOAuthCallback).toHaveBeenCalledOnce()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(mocks.toastSuccess).toHaveBeenCalledWith('Signed in successfully!')
})

it('does not finish a sign-in that is still being reported', async () => {
  render(<OAuthProviders status={mocks.status} />)
  const iframe = await waitForFrame()
  const exchange = withResolvers<{ success: boolean; message: string }>()
  mocks.exchangeOAuthCallback.mockReturnValueOnce(exchange.promise)

  postFrameMessage(iframe, 'flow-state')
  await waitFor(() =>
    expect(mocks.exchangeOAuthCallback).toHaveBeenCalledOnce()
  )
  postFrameMessage(iframe, 'flow-state')
  expect(mocks.exchangeOAuthCallback).toHaveBeenCalledOnce()

  exchange.resolve({ success: false, message: 'code already used' })
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'code already used'
  )
})

it('reports a rejected exchange through the completion hook without throwing at the caller', async () => {
  mocks.exchangeOAuthCallback.mockRejectedValueOnce(
    new AuthOperationError('Provider unreachable')
  )
  render(<OAuthProviders status={mocks.status} />)
  const iframe = await waitForFrame()

  postFrameMessage(iframe, 'flow-state')

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Provider unreachable'
  )
  expect(mocks.handleLoginResult).not.toHaveBeenCalled()
})
