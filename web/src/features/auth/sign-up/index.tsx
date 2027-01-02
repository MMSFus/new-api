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
import { Link, useSearch } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { useStatus } from '@/hooks/use-status'

import { AuthLayout } from '../auth-layout'
import { getOIDCAccountName } from '../lib/oauth'
import { isRegistrationOpen } from '../lib/registration'
import { SignUpForm } from './components/sign-up-form'

export function SignUp() {
  const { t } = useTranslation()
  const { redirect } = useSearch({ from: '/(auth)/sign-up' })
  const { status } = useStatus()
  const allowRegistration = isRegistrationOpen(status)

  return (
    <AuthLayout
      entry='sign-up'
      allowRegistration={allowRegistration}
      redirectTo={redirect}
    >
      <SignUpForm redirectTo={redirect} />
      {allowRegistration && status?.oidc_enabled && (
        <p className='text-muted-foreground text-center text-sm [overflow-wrap:anywhere]'>
          {t('Already have a {{name}} account?', {
            name: getOIDCAccountName(status),
          })}{' '}
          <Link
            to='/sign-in'
            search={redirect ? { redirect } : {}}
            className='text-primary font-medium underline underline-offset-4'
          >
            {t('Sign in')}
          </Link>
        </p>
      )}
    </AuthLayout>
  )
}
