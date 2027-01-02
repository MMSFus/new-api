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
import { ArrowRight, Fingerprint, Loader2 } from 'lucide-react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import {
  IconDiscord,
  IconGithub,
  IconLinuxDo,
  IconTelegram,
  IconWeChat,
} from '@/assets/brand-icons'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

import { useOAuthLogin } from '../hooks/use-oauth-login'
import { getOIDCAccountName, parseAuthorizationUrl } from '../lib/oauth'
import type { SystemStatus } from '../types'

type OAuthProvidersProps = {
  status: SystemStatus | null
  disabled?: boolean
  className?: string
  onWeChatLogin?: () => void
  isWeChatLoading?: boolean
  redirectTo?: string
  requireConsent?: () => boolean
  registration?: boolean
}

type ProviderButton = {
  key: string
  label: string
  onClick: () => void
  icon?: ReactNode
  disabled?: boolean
}

export function OAuthProviders({
  status,
  disabled = false,
  className,
  onWeChatLogin,
  isWeChatLoading = false,
  redirectTo,
  requireConsent,
  registration = false,
}: OAuthProvidersProps) {
  const { t } = useTranslation()
  const {
    isLoading,
    githubButtonText,
    githubButtonDisabled,
    handleGitHubLogin,
    handleDiscordLogin,
    handleOIDCLogin,
    handleLinuxDOLogin,
    handleTelegramLogin,
    handleCustomOAuthLogin,
  } = useOAuthLogin(status, redirectTo)

  const providerButtons: ProviderButton[] = []
  const oidc = status?.oidc_enabled
  const oidcOnly = registration && oidc
  const displayName = status?.oidc_display_name?.trim() || 'OIDC'
  const name = getOIDCAccountName(status)
  const endpoint = status?.oidc_authorization_endpoint ?? ''
  const configured = Boolean(
    status?.oidc_client_id?.trim() && parseAuthorizationUrl(endpoint)
  )

  if (status?.wechat_login && onWeChatLogin) {
    providerButtons.push({
      key: 'wechat',
      label: t('Continue with WeChat'),
      onClick: onWeChatLogin,
      icon: <IconWeChat className='h-4 w-4' />,
      disabled: isWeChatLoading,
    })
  }

  if (status?.github_oauth) {
    providerButtons.push({
      key: 'github',
      label: githubButtonText || t('Continue with GitHub'),
      onClick: handleGitHubLogin,
      icon: <IconGithub className='h-4 w-4' />,
      disabled: githubButtonDisabled,
    })
  }

  if (status?.discord_oauth) {
    providerButtons.push({
      key: 'discord',
      label: t('Continue with Discord'),
      onClick: handleDiscordLogin,
      icon: <IconDiscord className='h-4 w-4' />,
    })
  }

  if (status?.linuxdo_oauth) {
    providerButtons.push({
      key: 'linuxdo',
      label: t('Continue with LinuxDO'),
      onClick: handleLinuxDOLogin,
      icon: <IconLinuxDo className='h-4 w-4' />,
    })
  }

  if (status?.telegram_oauth) {
    providerButtons.push({
      key: 'telegram',
      label: t('Continue with Telegram'),
      onClick: handleTelegramLogin,
      icon: <IconTelegram data-icon='inline-start' />,
    })
  }

  // Custom OAuth providers
  const customProviders = status?.custom_oauth_providers
  if (customProviders && customProviders.length > 0) {
    for (const provider of customProviders) {
      providerButtons.push({
        key: `custom-${provider.slug}`,
        label: t('Continue with {{name}}', { name: provider.name }),
        onClick: () => handleCustomOAuthLogin(provider),
      })
    }
  }

  if (!oidc && !providerButtons.length) return null

  return (
    <div className={cn('grid min-w-0 gap-3', className)}>
      {oidc &&
        (configured ? (
          <Button
            className='h-auto min-h-12 w-full gap-2 rounded-xl py-2 text-[0.95rem] [overflow-wrap:anywhere] whitespace-normal'
            disabled={disabled || isLoading}
            type='button'
            onClick={() => {
              if (requireConsent && !requireConsent()) return
              void handleOIDCLogin(registration ? 'signup' : undefined)
            }}
          >
            {isLoading ? <Loader2 className='animate-spin' /> : <Fingerprint />}
            {registration
              ? t('Create a {{name}} account', { name })
              : t('Sign in with {{name}}', { name })}
            <ArrowRight />
          </Button>
        ) : (
          <Alert variant='destructive'>
            <AlertTitle>{t('OAuth failed')}</AlertTitle>
            <AlertDescription>
              {t(
                '{{provider}} is not fully configured. Please contact the administrator.',
                { provider: displayName }
              )}
            </AlertDescription>
          </Alert>
        ))}
      {!oidcOnly &&
        providerButtons.map(
          ({ key, label, onClick, icon, disabled: extraDisabled }) => (
            <Button
              key={key}
              variant='outline'
              type='button'
              disabled={disabled || isLoading || extraDisabled}
              onClick={() => {
                if (!requireConsent || requireConsent()) onClick()
              }}
              className='h-auto min-h-11 w-full justify-center gap-2 rounded-lg py-2 [overflow-wrap:anywhere] whitespace-normal'
            >
              {icon}
              {label}
            </Button>
          )
        )}
    </div>
  )
}
