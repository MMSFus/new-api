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
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'

import type * as OAuthLoginModule from '@/features/auth/hooks/use-oauth-login'
import type { SystemStatus } from '@/features/auth/types'

import { SignUpForm } from '../components/sign-up-form'

const mocks = vi.hoisted(() => ({
  status: null as SystemStatus | null,
  loading: false,
  handleOIDCLogin: vi.fn(),
  logout: vi.fn(),
  createOAuthFlow: vi.fn(),
  handleLoginResult: vi.fn(),
}))

vi.mock('@/hooks/use-status', () => ({
  useStatus: () => ({
    status: mocks.status,
    loading: mocks.loading,
    error: null,
  }),
}))

vi.mock('@/features/auth/api', () => ({
  register: vi.fn(),
  logout: mocks.logout,
  createOAuthFlow: mocks.createOAuthFlow,
  wechatLoginByCode: vi.fn(),
}))

vi.mock('@/features/auth/hooks/use-auth-redirect', () => ({
  useAuthRedirect: () => ({
    redirectToLogin: vi.fn(),
    handleLoginResult: mocks.handleLoginResult,
  }),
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
    handleCustomOAuthLogin: vi.fn(),
  }),
}))

const authorizationEndpoint = 'https://auth.example/authorize'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.loading = false
  mocks.logout.mockResolvedValue({ success: true })
  mocks.createOAuthFlow.mockResolvedValue('flow-state')
  mocks.handleLoginResult.mockResolvedValue(true)
  mocks.status = {
    register_enabled: true,
    password_register_enabled: false,
    oidc_enabled: true,
    oidc_display_name: 'Moments Auth',
    oidc_client_id: 'client-id',
    oidc_authorization_endpoint: authorizationEndpoint,
    email_verification: true,
  }
})

it.each([true, false])(
  'uses only OIDC for registration when enabled (password setting %s)',
  async (enabled) => {
    mocks.status = {
      ...mocks.status,
      password_register_enabled: enabled,
      github_oauth: true,
    }
    render(<SignUpForm />)
    expect(document.querySelector('iframe')).toBeNull()
    expect(screen.queryByLabelText('Password')).toBeNull()
    expect(screen.queryByText(/GitHub/)).toBeNull()
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Create a Moments account' }))
    expect(mocks.handleOIDCLogin).toHaveBeenCalledWith('signup')
  }
)

it('requires explicit consent and an explicit registration click', async () => {
  const user = userEvent.setup()
  mocks.status = { ...mocks.status, user_agreement_enabled: true }
  render(<SignUpForm />)
  const action = screen.getByRole('button', {
    name: 'Create a Moments account',
  })
  await user.click(action)
  expect(screen.getByRole('alert')).toBeVisible()
  await user.click(screen.getByRole('checkbox'))
  expect(mocks.handleOIDCLogin).not.toHaveBeenCalled()
  expect(mocks.createOAuthFlow).not.toHaveBeenCalled()
  await user.click(action)
  expect(mocks.handleOIDCLogin).toHaveBeenCalledOnce()
})

it('shows the full password form without an OIDC entry when OIDC is disabled', () => {
  mocks.status = {
    ...mocks.status,
    password_register_enabled: true,
    oidc_enabled: false,
  }
  render(<SignUpForm />)

  expect(screen.getByLabelText('Username')).toBeVisible()
  expect(screen.getByLabelText('Password')).toBeVisible()
  expect(screen.getByLabelText('Confirm password')).toBeVisible()
  expect(screen.getByText('Send code')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Create account' })).toBeEnabled()
  expect(
    screen.queryByRole('button', { name: 'Continue with Moments Auth' })
  ).not.toBeInTheDocument()
})

it('shows a closed state when all registration is disabled', () => {
  mocks.status = {
    register_enabled: false,
    password_register_enabled: false,
    oidc_enabled: true,
  }
  render(<SignUpForm />)

  expect(screen.getByText('Registration is closed')).toBeVisible()
  expect(
    screen.getByText(
      'This system is not currently accepting new account registrations.'
    )
  ).toBeVisible()
  expect(
    document.querySelector('iframe[title="Moments Auth authorization"]')
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('button', { name: 'Continue in window' })
  ).not.toBeInTheDocument()
})

it('shows an unavailable state when no registration method can create an account', () => {
  mocks.status = {
    register_enabled: true,
    password_register_enabled: false,
    oidc_enabled: false,
  }
  render(<SignUpForm />)

  expect(screen.getByText('Registration is unavailable')).toBeVisible()
  expect(
    screen.getByText(
      'There is currently no registration method available. Please contact the administrator.'
    )
  ).toBeVisible()
})

it('does not flash the password form while status is loading', () => {
  mocks.status = null
  mocks.loading = true
  render(<SignUpForm />)

  expect(
    screen.getByRole('status', { name: 'Loading registration options' })
  ).toBeVisible()
  expect(screen.queryByLabelText('Username')).not.toBeInTheDocument()
})
