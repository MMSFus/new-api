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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'

import type * as OAuthLoginModule from '@/features/auth/hooks/use-oauth-login'
import type { SystemStatus } from '@/features/auth/types'
import { STATUS_QUERY_KEY } from '@/lib/status-query'

import { UserAuthForm } from '../components/user-auth-form'

const mocks = vi.hoisted(() => ({
  status: null as SystemStatus | null,
  supported: false,
  handleOIDCLogin: vi.fn(),
  handleCustomOAuthLogin: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  createOAuthFlow: vi.fn(),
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
    turnstileReady: true,
    turnstileProps: {},
    turnstileWidgetKey: 0,
    consumeTurnstileToken: () => '',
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
  isPasskeySupported: () => Promise.resolve(mocks.supported),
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

beforeEach(() => {
  vi.clearAllMocks()
  mocks.supported = false
  mocks.logout.mockResolvedValue({ success: true })
  mocks.createOAuthFlow.mockResolvedValue('flow-state')
  mocks.handleLoginResult.mockResolvedValue(true)
  mocks.status = {
    system_name: 'Huidian',
    oidc_enabled: true,
    oidc_display_name: 'Moments Auth',
    oidc_client_id: 'client-id',
    oidc_authorization_endpoint: authorizationEndpoint,
    password_login_enabled: true,
    passkey_login: false,
  }
})

it('only starts OIDC on an explicit click, even after accepting the terms', async () => {
  const user = userEvent.setup()
  mocks.status = {
    ...mocks.status,
    user_agreement_enabled: true,
    privacy_policy_enabled: true,
  }
  render(<UserAuthForm />)
  const submit = screen.getByRole('button', { name: 'Sign in with Moments' })
  expect(document.querySelector('iframe')).toBeNull()
  expect(screen.queryByLabelText('Password')).toBeNull()
  await user.click(submit)
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Please agree to the legal terms first'
  )
  expect(mocks.handleOIDCLogin).not.toHaveBeenCalled()
  expect(screen.getByRole('checkbox')).toHaveFocus()
  expect(screen.getByRole('checkbox')).toHaveAttribute('aria-invalid', 'true')
  await user.keyboard(' ')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(mocks.logout).not.toHaveBeenCalled()
  expect(mocks.createOAuthFlow).not.toHaveBeenCalled()
  expect(mocks.handleOIDCLogin).not.toHaveBeenCalled()
  await user.click(submit)
  expect(mocks.handleOIDCLogin).toHaveBeenCalledOnce()
})

it('opens the original account without leaving the page and returns to the provider', async () => {
  const user = userEvent.setup()
  render(<UserAuthForm />)
  await user.click(
    screen.getByRole('button', { name: 'Existing Huidian account' })
  )
  expect(screen.getByLabelText('Username or Email')).toHaveFocus()
  expect(screen.getByLabelText('Password')).toBeVisible()
  expect(screen.getByText('Forgot password?')).toBeVisible()
  expect(
    screen.queryByRole('button', { name: 'Sign in with Moments' })
  ).toBeNull()
  await user.click(
    screen.getByRole('button', { name: 'Back to sign-in options' })
  )
  expect(screen.queryByLabelText('Password')).toBeNull()
  expect(
    screen.getByRole('button', { name: 'Sign in with Moments' })
  ).toBeVisible()
})

it('keeps all configured providers as separate actions', async () => {
  mocks.status = {
    ...mocks.status,
    custom_oauth_providers: [customProvider],
    password_login_enabled: false,
  }
  render(<UserAuthForm />)
  expect(
    screen.getByRole('button', { name: 'Sign in with Moments' })
  ).toBeVisible()
  expect(screen.queryByText('Existing Huidian account')).toBeNull()
  await userEvent
    .setup()
    .click(screen.getByRole('button', { name: /Acme SSO/ }))
  expect(mocks.handleCustomOAuthLogin).toHaveBeenCalledWith(customProvider)
})

it('does not embed a single custom provider', async () => {
  mocks.status = {
    ...mocks.status,
    oidc_enabled: false,
    custom_oauth_providers: [customProvider],
  }
  render(<UserAuthForm />)
  await userEvent
    .setup()
    .click(screen.getByRole('button', { name: /Acme SSO/ }))
  expect(mocks.handleCustomOAuthLogin).toHaveBeenCalledWith(customProvider)
  expect(document.querySelector('iframe')).toBeNull()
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
  mocks.login.mockResolvedValue({ success: true, data: { id: 1 } })
  render(<UserAuthForm redirectTo='/console/keys' />)

  await user.click(
    screen.getByRole('button', { name: 'Existing Huidian account' })
  )
  await user.type(screen.getByLabelText('Username or Email'), 'alice')
  await user.type(screen.getByLabelText('Password'), 'password-123')
  const submit = screen.getByRole('button', { name: 'Sign in' })
  expect(submit).toBeEnabled()
  await user.click(submit)

  expect(mocks.login).not.toHaveBeenCalled()
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Please agree to the legal terms first'
  )
  await user.click(screen.getByRole('checkbox'))
  await user.click(submit)
  expect(mocks.handleLoginResult).toHaveBeenCalledWith(
    { id: 1 },
    '/console/keys'
  )
})

it('keeps passkey available with the same consent check when password login is off', async () => {
  mocks.supported = true
  mocks.status = {
    ...mocks.status,
    password_login_enabled: false,
    passkey_login: true,
    privacy_policy_enabled: true,
  }
  const client = new QueryClient()
  client.setQueryData(STATUS_QUERY_KEY, mocks.status)
  render(
    <QueryClientProvider client={client}>
      <UserAuthForm />
    </QueryClientProvider>
  )
  expect(screen.queryByText('Existing Huidian account')).toBeNull()
  const passkey = await screen.findByRole('button', {
    name: 'Sign in with Passkey',
  })
  await waitFor(() => expect(passkey).toBeEnabled())
  await userEvent.setup().click(passkey)
  expect(screen.getByRole('checkbox')).toHaveFocus()
})

it('allows long account labels to wrap alongside an unsupported passkey action', () => {
  const name = 'LongAccountName'.repeat(5)
  mocks.status = { ...mocks.status, system_name: name, passkey_login: true }
  const client = new QueryClient()
  client.setQueryData(STATUS_QUERY_KEY, mocks.status)
  render(
    <QueryClientProvider client={client}>
      <UserAuthForm />
    </QueryClientProvider>
  )
  expect(
    screen.getByRole('button', { name: `Existing ${name} account` })
  ).toHaveClass('min-w-0', 'whitespace-normal')
  expect(
    screen.getByRole('button', { name: 'Sign in with Passkey' })
  ).toBeDisabled()
  expect(
    screen.getByText('Passkey is not supported on this device.')
  ).toBeVisible()
})
