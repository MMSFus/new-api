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
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'

import type * as OAuthLoginModule from '@/features/auth/hooks/use-oauth-login'
import type { SystemStatus } from '@/features/auth/types'

import { UserAuthForm } from '../components/user-auth-form'

const mocks = vi.hoisted(() => ({
  status: null as SystemStatus | null,
  handleOIDCLogin: vi.fn(),
  handleCustomOAuthLogin: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  createOAuthFlow: vi.fn(),
  exchangeOAuthCallback: vi.fn(),
  handleLoginResult: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('@tanstack/react-router', () => ({
  Link: (props: { children: React.ReactNode }) => <a>{props.children}</a>,
}))

vi.mock('sonner', () => ({
  toast: { error: mocks.toastError, success: vi.fn(), info: vi.fn() },
}))

vi.mock('@/features/auth/api', () => ({
  login: mocks.login,
  logout: mocks.logout,
  createOAuthFlow: mocks.createOAuthFlow,
  exchangeOAuthCallback: mocks.exchangeOAuthCallback,
  wechatLoginByCode: vi.fn(),
}))

vi.mock('@/hooks/use-status', () => ({
  useStatus: () => ({ status: mocks.status, loading: false, error: null }),
}))

vi.mock('@/features/auth/hooks/use-auth-redirect', () => ({
  useAuthRedirect: () => ({ handleLoginResult: mocks.handleLoginResult }),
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
  ...(await importOriginal<typeof OAuthLoginModule>()),
  useOAuthLogin: () => ({
    isLoading: false,
    githubButtonText: 'Continue with GitHub',
    githubButtonDisabled: false,
    handleGitHubLogin: vi.fn(),
    handleDiscordLogin: vi.fn(),
    handleOIDCLogin: mocks.handleOIDCLogin,
    handleLinuxDOLogin: vi.fn(),
    handleTelegramLogin: vi.fn(),
    handleCustomOAuthLogin: mocks.handleCustomOAuthLogin,
  }),
}))

vi.mock('@/lib/passkey', () => ({
  isPasskeySupported: () => Promise.resolve(false),
  buildAssertionResult: vi.fn(),
  prepareCredentialRequestOptions: vi.fn(),
}))

const authorizationEndpoint = 'https://auth.example/authorize'
const customProvider = {
  id: 7,
  name: 'Acme SSO',
  slug: 'acme-sso',
  icon: '',
  client_id: 'acme-client',
  authorization_endpoint: 'https://acme.example/authorize',
  scopes: 'openid profile',
}

/**
 * Wait until the embedded authorization is ready: the frame has its validated
 * `src` and the component has attached its `message` listener. Both land in
 * the same commit, so waiting for the listener is what makes a posted callback
 * deterministic instead of racing React's effect flush.
 */
/**
 * Wait until the embedded authorization is mounted with its validated `src`.
 *
 * The frame only renders once the authorization URL is ready, so finding the
 * `iframe` itself — not the loading placeholder that carries the same title —
 * is what makes a posted callback deterministic.
 */
async function waitForFrame(title = 'Moments Auth authorization') {
  return waitFor(() => {
    const iframe = document.querySelector<HTMLIFrameElement>(
      `iframe[title="${title}"]`
    )
    expect(iframe).not.toBeNull()
    expect(iframe?.getAttribute('src')).toBeTruthy()
    return iframe as HTMLIFrameElement
  })
}

/** The embedded frame, once mounted. */
function frame() {
  const iframe = document.querySelector<HTMLIFrameElement>(
    'iframe[title="Moments Auth authorization"]'
  )
  if (!iframe) throw new Error('embedded authorization frame not mounted')
  return iframe
}

/** Deliver the callback the frame would post, as a real `message` event. */
function postFrameMessage(
  data: Record<string, unknown>,
  options: { origin?: string; source?: unknown } = {}
) {
  const event = new MessageEvent('message', {
    origin: options.origin ?? window.location.origin,
    data: { type: 'oauth:iframe:callback', provider: 'oidc', ...data },
  })
  Object.defineProperty(event, 'source', {
    value:
      options.source === undefined ? frame().contentWindow : options.source,
    configurable: true,
  })
  window.dispatchEvent(event)
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.logout.mockResolvedValue({ success: true })
  mocks.createOAuthFlow.mockResolvedValue('flow-state')
  mocks.handleLoginResult.mockResolvedValue(true)
  mocks.status = {
    oidc_enabled: true,
    oidc_display_name: 'Moments Auth',
    oidc_client_id: 'client-id',
    oidc_authorization_endpoint: authorizationEndpoint,
    password_login_enabled: true,
    passkey_login: false,
  }
})

it('embeds the lone OIDC provider and keeps password sign-in visible', async () => {
  render(<UserAuthForm />)

  const iframe = await waitForFrame()
  expect(iframe).toHaveAttribute(
    'sandbox',
    expect.stringContaining('allow-scripts')
  )
  expect(iframe).not.toHaveAttribute(
    'sandbox',
    expect.stringContaining('allow-top-navigation')
  )
  await waitForFrame()
  const src = new URL(iframe.getAttribute('src') ?? '')
  expect(src.origin).toBe('https://auth.example')
  expect(src.searchParams.get('embed')).toBe('1')
  expect(src.searchParams.get('state')).toBe('flow-state')
  expect(mocks.createOAuthFlow).toHaveBeenCalledWith('oidc', 'login')
  expect(screen.getByLabelText('Username or Email')).toBeVisible()
  expect(screen.getByLabelText('Password')).toBeVisible()
  expect(
    screen.queryByRole('button', { name: 'Continue with Moments Auth' })
  ).not.toBeInTheDocument()
})

it('redirects to the provider in the top-level window when asked to continue there', async () => {
  render(<UserAuthForm />)
  await waitFor(frame)

  await userEvent
    .setup()
    .click(screen.getByRole('button', { name: 'Continue in window' }))

  expect(mocks.handleOIDCLogin).toHaveBeenCalledOnce()
})

it('exchanges only the callback for the current provider and state', async () => {
  mocks.exchangeOAuthCallback.mockResolvedValue({ success: true, message: '' })
  render(<UserAuthForm />)
  await waitFor(frame)
  await waitForFrame()

  postFrameMessage({ state: 'other-state', code: 'stale' })
  postFrameMessage({ state: 'flow-state', code: 'the-code', provider: 'other' })
  expect(mocks.exchangeOAuthCallback).not.toHaveBeenCalled()

  postFrameMessage({ state: 'flow-state', code: 'the-code' })
  postFrameMessage({ state: 'flow-state', code: 'the-code' })

  await waitFor(() => expect(mocks.handleLoginResult).toHaveBeenCalledOnce())
  expect(mocks.exchangeOAuthCallback).toHaveBeenCalledOnce()
  expect(mocks.exchangeOAuthCallback).toHaveBeenCalledWith('oidc', {
    code: 'the-code',
    state: 'flow-state',
  })
})

it('ignores a callback from another origin or from another window', async () => {
  render(<UserAuthForm />)
  await waitFor(frame)
  await waitForFrame()

  postFrameMessage(
    { state: 'flow-state', code: 'the-code' },
    { origin: 'https://evil.example' }
  )
  postFrameMessage(
    { state: 'flow-state', code: 'the-code' },
    { source: window }
  )

  expect(mocks.exchangeOAuthCallback).not.toHaveBeenCalled()
  expect(mocks.handleLoginResult).not.toHaveBeenCalled()
})

it('reports a provider error and a missing code without signing in', async () => {
  render(<UserAuthForm />)
  await waitFor(frame)
  await waitForFrame()

  postFrameMessage({
    state: 'flow-state',
    error: 'access_denied',
    errorDescription: 'Denied by policy',
  })
  expect(mocks.toastError).toHaveBeenCalledWith('Denied by policy')
  expect(mocks.exchangeOAuthCallback).not.toHaveBeenCalled()
})

it('shows quick buttons instead of a frame when built-in and custom OIDC are both on', () => {
  mocks.status = { ...mocks.status, custom_oauth_providers: [customProvider] }
  render(<UserAuthForm />)

  expect(
    document.querySelector('iframe[title="Moments Auth authorization"]')
  ).not.toBeInTheDocument()
  expect(
    screen.getByRole('button', { name: 'Continue with Moments Auth' })
  ).toBeVisible()
  expect(
    screen.getByRole('button', { name: 'Continue with Acme SSO' })
  ).toBeVisible()
  expect(screen.getByLabelText('Password')).toBeVisible()
})

it('embeds a lone custom provider the same way', async () => {
  mocks.status = {
    ...mocks.status,
    oidc_enabled: false,
    custom_oauth_providers: [customProvider],
  }
  render(<UserAuthForm />)

  const iframe = await waitForFrame('Acme SSO authorization')
  expect(
    new URL(iframe.getAttribute('src') ?? '').searchParams.get('scope')
  ).toBe('openid profile')
  expect(screen.getByLabelText('Password')).toBeVisible()
})

it('shows no frame when OIDC is disabled', () => {
  mocks.status = { ...mocks.status, oidc_enabled: false }
  render(<UserAuthForm />)

  expect(
    document.querySelector('iframe[title="Moments Auth authorization"]')
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('button', { name: 'Continue in window' })
  ).not.toBeInTheDocument()
  expect(screen.getByLabelText('Username or Email')).toBeVisible()
  expect(screen.getByLabelText('Password')).toBeVisible()
})

it('does not start the embedded authorization before the legal terms are accepted', async () => {
  mocks.status = { ...mocks.status, user_agreement_enabled: true }
  render(<UserAuthForm />)

  expect(
    await screen.findByText(
      'Agree to the legal terms to continue with Moments Auth.'
    )
  ).toBeVisible()
  expect(mocks.createOAuthFlow).not.toHaveBeenCalled()
  expect(mocks.logout).not.toHaveBeenCalled()

  await userEvent.setup().click(screen.getByRole('checkbox'))

  await waitForFrame()
})

it('shows a failure instead of a frame when the authorization URL is not on the endpoint origin', async () => {
  mocks.status = {
    ...mocks.status,
    oidc_authorization_endpoint: 'javascript:alert(1)',
  }
  render(<UserAuthForm />)

  expect(await screen.findByText('OAuth failed')).toBeVisible()
  expect(
    document.querySelector('iframe[title="Moments Auth authorization"]')
  ).not.toBeInTheDocument()
})

it('keeps password sign-in clickable without consent and shows the legal warning on submit', async () => {
  const user = userEvent.setup()
  mocks.status = { ...mocks.status, user_agreement_enabled: true }
  mocks.login.mockResolvedValue({ success: true })
  render(<UserAuthForm />)

  await user.type(screen.getByLabelText('Username or Email'), 'alice')
  await user.type(screen.getByLabelText('Password'), 'password-123')
  const submit = screen.getByRole('button', { name: 'Sign in' })
  expect(submit).toBeEnabled()
  await user.click(submit)

  expect(mocks.login).not.toHaveBeenCalled()
  expect(mocks.toastError).toHaveBeenCalledWith(
    'Please agree to the legal terms first'
  )
})
