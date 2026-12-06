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

import { useEmbeddedOAuthCompletion } from '../hooks/use-embedded-oauth-completion'
import { useOAuthLogin } from '../hooks/use-oauth-login'
import {
  getEmbeddedAuthorizationProvider,
  isEmbeddedAuthorizationConfigured,
} from '../lib/oauth-iframe'
import type { SystemStatus } from '../types'
import { EmbeddedAuthorization } from './embedded-authorization'

type OAuthProvidersProps = {
  status: SystemStatus | null
  disabled?: boolean
  className?: string
  onWeChatLogin?: () => void
  isWeChatLoading?: boolean
  redirectTo?: string
  /** The legal terms are still outstanding, so no authorization may start. */
  consentPending?: boolean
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
  consentPending = false,
}: OAuthProvidersProps) {
  const completeEmbeddedLogin = useEmbeddedOAuthCompletion()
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
  const embeddedProvider = getEmbeddedAuthorizationProvider(status)
  const embedProvider = embeddedProvider !== null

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

  if (status?.oidc_enabled && !embedProvider) {
    const oidcDisplayName = status.oidc_display_name?.trim() || 'OIDC'
    providerButtons.push({
      key: 'oidc',
      label: t('Continue with {{name}}', {
        name: oidcDisplayName,
      }),
      onClick: handleOIDCLogin,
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
      if (embedProvider) continue
      providerButtons.push({
        key: `custom-${provider.slug}`,
        label: t('Continue with {{name}}', { name: provider.name }),
        onClick: () => handleCustomOAuthLogin(provider),
      })
    }
  }

  // Top-level redirect for the embedded provider: the fallback that always works.
  const openEmbeddedInWindow = () => {
    if (embeddedProvider?.slug === 'oidc') return handleOIDCLogin()
    const custom = status?.custom_oauth_providers?.find(
      (provider) => provider.slug === embeddedProvider?.slug
    )
    if (custom) return handleCustomOAuthLogin(custom)
    return undefined
  }

  let embedded: ReactNode = null
  if (embeddedProvider) {
    const configured = isEmbeddedAuthorizationConfigured(embeddedProvider)
    embedded = configured ? (
      <EmbeddedAuthorization
        provider={embeddedProvider}
        consentGranted={!consentPending}
        disabled={disabled}
        redirectTo={redirectTo}
        onComplete={completeEmbeddedLogin}
        onContinueInWindow={openEmbeddedInWindow}
      />
    ) : (
      <Alert variant='destructive'>
        <AlertTitle>{t('OAuth failed')}</AlertTitle>
        <AlertDescription>
          {t(
            '{{provider}} is not fully configured. Please contact the administrator.',
            { provider: embeddedProvider.label }
          )}
        </AlertDescription>
      </Alert>
    )
  }

  if (providerButtons.length === 0 && !embedded) return null

  return (
    <div className={cn('space-y-3', className)}>
      {embedded}
      {providerButtons.length > 0 && (
        <>
          <div className='relative'>
            <div className='absolute inset-0 flex items-center'>
              <span className='w-full border-t' />
            </div>
            <div className='relative flex justify-center text-xs uppercase'>
              <span className='bg-background text-muted-foreground px-2'>
                {t('Or continue with')}
              </span>
            </div>
          </div>

          <div className='flex flex-col gap-2'>
            {providerButtons.map(
              ({ key, label, onClick, icon, disabled: extraDisabled }) => (
                <Button
                  key={key}
                  variant='outline'
                  type='button'
                  disabled={disabled || isLoading || extraDisabled}
                  onClick={onClick}
                  className='h-11 w-full justify-center gap-2 rounded-lg'
                >
                  {icon}
                  {label}
                </Button>
              )
            )}
          </div>
        </>
      )}
    </div>
  )
}
