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
import { useSearch } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { useStatus } from '@/hooks/use-status'

import { AuthLayout } from '../auth-layout'
import { getOIDCAccountName } from '../lib/oauth'
import { isRegistrationOpen } from '../lib/registration'
import { UserAuthForm } from './components/user-auth-form'

export function SignIn() {
  const { t } = useTranslation()
  const { redirect, notice } = useSearch({ from: '/(auth)/sign-in' })
  const { status } = useStatus()

  return (
    <AuthLayout
      entry='sign-in'
      allowRegistration={isRegistrationOpen(status)}
      redirectTo={redirect}
    >
      {notice === 'email-in-use' && status?.oidc_enabled && (
        <Alert>
          <AlertTitle>{t('Email address is already in use')}</AlertTitle>
          <AlertDescription>
            {t(
              'Sign in with your existing account, then link {{name}} under Security & Access → Account Bindings (OIDC).',
              { name: getOIDCAccountName(status) }
            )}
          </AlertDescription>
        </Alert>
      )}
      <UserAuthForm redirectTo={redirect} />
    </AuthLayout>
  )
}
