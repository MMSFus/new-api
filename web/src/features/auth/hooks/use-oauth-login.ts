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
import i18next from 'i18next'
import { useState, useRef, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { clearAuthentication } from '@/lib/api'
import { handleServerError } from '@/lib/handle-server-error'
import { AuthOperationError } from '@/lib/secure-verification'
import { createServerError } from '@/lib/server-error-message'

import { createOAuthAuthorization, createOAuthFlow, logout } from '../api'
import {
  buildGitHubOAuthUrl,
  buildDiscordOAuthUrl,
  buildLinuxDOOAuthUrl,
  parseAuthorizationUrl,
} from '../lib/oauth'
import { rememberOAuthLoginRedirect } from '../lib/oauth-callback-mode'
import type { EmbeddedOAuthProvider } from '../lib/oauth-iframe'
import type { SystemStatus, CustomOAuthProviderInfo } from '../types'

/**
 * Sign out any stale session before a new authorization starts.
 *
 * Shared by the top-level redirect handlers and the embedded iframe so a
 * login started in either place cannot inherit an old session.
 */
async function resetOAuthSession(): Promise<void> {
  const response = await logout()
  if (!response.success) {
    throw createServerError(response, i18next.t('Failed to sign out session'))
  }
  clearAuthentication()
}

/** The built-in OIDC provider as an OIDC-style authorization target. */
export function getBuiltInOIDCProvider(
  status: SystemStatus | null | undefined
): EmbeddedOAuthProvider | null {
  if (!status?.oidc_enabled) return null
  if (!status.oidc_authorization_endpoint || !status.oidc_client_id) return null
  return {
    slug: 'oidc',
    label: status.oidc_display_name?.trim() || 'OIDC',
    authorizationEndpoint: status.oidc_authorization_endpoint,
    clientId: status.oidc_client_id,
  }
}

/**
 * Start a login authorization with an OIDC-style provider and return its
 * authorization URL and AuthFlow state, without navigating anywhere.
 *
 * Shared by the top-level redirect handlers and the embedded iframe so both
 * run the same session reset, AuthFlow state and redirect memory. Only the
 * embedded form asks the provider for its framed sign-in page (`embed=1`).
 */
export async function prepareProviderAuthorization(
  provider: EmbeddedOAuthProvider,
  redirectTo?: string,
  options: { embedded?: boolean; screen?: 'signup' } = {}
): Promise<{ state: string; url: string }> {
  const url = parseAuthorizationUrl(provider.authorizationEndpoint)
  if (!url) throw new AuthOperationError('Failed to initialize OAuth')
  await resetOAuthSession()
  const state = await createOAuthFlow(provider.slug, 'login')
  rememberOAuthLoginRedirect(state, redirectTo)

  url.searchParams.set('client_id', provider.clientId)
  url.searchParams.set(
    'redirect_uri',
    `${window.location.origin}/oauth/${provider.slug}`
  )
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('scope', provider.scopes ?? 'openid profile email')
  url.searchParams.set('state', state)
  if (options.embedded) url.searchParams.set('embed', '1')
  else url.searchParams.delete('embed')
  if (options.screen === 'signup') url.searchParams.set('screen_hint', 'signup')
  else if (provider.slug === 'oidc') url.searchParams.delete('screen_hint')
  return { state, url: url.toString() }
}

/**
 * Hook for managing OAuth login
 */
export function useOAuthLogin(
  status: SystemStatus | null,
  redirectTo?: string
) {
  const { t } = useTranslation()
  const [isLoading, setIsLoading] = useState(false)
  const [githubButtonText, setGithubButtonText] = useState('')
  const [githubButtonDisabled, setGithubButtonDisabled] = useState(false)
  const githubTimeoutRef = useRef<NodeJS.Timeout | null>(null)

  useEffect(() => {
    return () => {
      if (githubTimeoutRef.current) {
        clearTimeout(githubTimeoutRef.current)
      }
    }
  }, [])

  const handleGitHubLogin = async () => {
    if (!status?.github_client_id) return
    if (githubButtonDisabled) return

    setIsLoading(true)
    setGithubButtonDisabled(true)
    setGithubButtonText(t('Redirecting to GitHub...'))

    if (githubTimeoutRef.current) {
      clearTimeout(githubTimeoutRef.current)
    }

    githubTimeoutRef.current = setTimeout(() => {
      setIsLoading(false)
      setGithubButtonText(
        t('Request timed out, please refresh and restart GitHub login')
      )
      setGithubButtonDisabled(true)
    }, 20000)

    try {
      await resetOAuthSession()
      const state = await createOAuthFlow('github', 'login')
      rememberOAuthLoginRedirect(state, redirectTo)

      const url = buildGitHubOAuthUrl(status.github_client_id, state)
      window.open(url, '_self')
    } catch (error) {
      handleServerError(
        AuthOperationError.from(error, t('Failed to start GitHub login'))
      )
      if (githubTimeoutRef.current) {
        clearTimeout(githubTimeoutRef.current)
      }
      setIsLoading(false)
      setGithubButtonText('')
      setGithubButtonDisabled(false)
    }
  }

  const handleDiscordLogin = async () => {
    if (!status?.discord_client_id) return

    setIsLoading(true)
    try {
      await resetOAuthSession()
      const state = await createOAuthFlow('discord', 'login')
      rememberOAuthLoginRedirect(state, redirectTo)

      const url = buildDiscordOAuthUrl(status.discord_client_id, state)
      window.open(url, '_self')
    } catch (error) {
      handleServerError(
        AuthOperationError.from(error, t('Failed to start Discord login'))
      )
    } finally {
      setIsLoading(false)
    }
  }

  const handleOIDCLogin = async (screen?: 'signup') => {
    const provider = getBuiltInOIDCProvider(status)
    if (!provider) return

    setIsLoading(true)
    try {
      const { url } = await prepareProviderAuthorization(provider, redirectTo, {
        screen,
      })
      window.open(url, '_self')
    } catch (error) {
      handleServerError(
        AuthOperationError.from(error, t('Failed to start OIDC login'))
      )
    } finally {
      setIsLoading(false)
    }
  }
  const handleLinuxDOLogin = async () => {
    if (!status?.linuxdo_client_id) return

    setIsLoading(true)
    try {
      await resetOAuthSession()
      const state = await createOAuthFlow('linuxdo', 'login')
      rememberOAuthLoginRedirect(state, redirectTo)

      const url = buildLinuxDOOAuthUrl(status.linuxdo_client_id, state)
      window.open(url, '_self')
    } catch (error) {
      handleServerError(
        AuthOperationError.from(error, t('Failed to start LinuxDO login'))
      )
    } finally {
      setIsLoading(false)
    }
  }

  const handleTelegramLogin = async () => {
    if (!status?.telegram_oauth_configured) {
      toast.error(
        t(
          'Telegram OAuth is not configured or enabled. Please contact your administrator.'
        )
      )
      return
    }
    setIsLoading(true)
    try {
      const authorization = await createOAuthAuthorization('telegram', 'login')
      if (!authorization.authorizationUrl) {
        throw new AuthOperationError('Failed to initialize OAuth')
      }
      await resetOAuthSession()
      rememberOAuthLoginRedirect(authorization.state, redirectTo)
      window.open(authorization.authorizationUrl, '_self')
    } catch (error) {
      handleServerError(AuthOperationError.from(error))
    } finally {
      setIsLoading(false)
    }
  }

  const handleCustomOAuthLogin = async (provider: CustomOAuthProviderInfo) => {
    if (!provider.authorization_endpoint || !provider.client_id) return

    setIsLoading(true)
    try {
      const { url } = await prepareProviderAuthorization(
        {
          slug: provider.slug,
          label: provider.name,
          authorizationEndpoint: provider.authorization_endpoint,
          clientId: provider.client_id,
          scopes: provider.scopes,
        },
        redirectTo
      )
      window.open(url, '_self')
    } catch (error) {
      handleServerError(
        AuthOperationError.from(
          error,
          t('Failed to start {{provider}} login', { provider: provider.name })
        )
      )
    } finally {
      setIsLoading(false)
    }
  }

  return {
    isLoading,
    githubButtonText,
    githubButtonDisabled,
    handleGitHubLogin,
    handleDiscordLogin,
    handleOIDCLogin,
    handleLinuxDOLogin,
    handleTelegramLogin,
    handleCustomOAuthLogin,
  }
}
