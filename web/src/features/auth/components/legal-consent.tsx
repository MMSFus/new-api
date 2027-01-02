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
import type { Ref } from 'react'
import { useTranslation } from 'react-i18next'

import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'

import type { SystemStatus } from '../types'

interface LegalConsentProps {
  status: SystemStatus | null
  checkboxRef?: Ref<HTMLElement>
  checked: boolean
  onCheckedChange: (nextValue: boolean) => void
  showError?: boolean
  className?: string
}

export function LegalConsent({
  status,
  checked,
  checkboxRef,
  onCheckedChange,
  showError,
  className,
}: LegalConsentProps) {
  const { t } = useTranslation()
  const hasUserAgreement = Boolean(status?.user_agreement_enabled)
  const hasPrivacyPolicy = Boolean(status?.privacy_policy_enabled)

  if (!hasUserAgreement && !hasPrivacyPolicy) {
    return null
  }

  const handleChange = (value: boolean) => {
    onCheckedChange(value === true)
  }

  return (
    <div className='grid justify-items-center gap-1'>
      <div className={cn('flex min-h-10 items-start gap-2 py-2.5', className)}>
        <Checkbox
          ref={checkboxRef}
          id='legal-consent'
          aria-invalid={showError || undefined}
          aria-describedby={showError ? 'legal-consent-error' : undefined}
          checked={checked}
          onCheckedChange={handleChange}
          className='mt-0.5'
        />
        <Label
          htmlFor='legal-consent'
          className='text-muted-foreground items-start gap-1 text-left text-xs leading-5 font-normal'
        >
          <span>
            {t('I have read and agree to the')}{' '}
            {hasUserAgreement && (
              <a
                href='/user-agreement'
                target='_blank'
                rel='noopener noreferrer'
                className='text-primary underline underline-offset-4'
              >
                {t('User Agreement')}
              </a>
            )}
            {hasUserAgreement && hasPrivacyPolicy && ` ${t('and')} `}
            {hasPrivacyPolicy && (
              <a
                href='/privacy-policy'
                target='_blank'
                rel='noopener noreferrer'
                className='text-primary underline underline-offset-4'
              >
                {t('Privacy Policy')}
              </a>
            )}
          </span>
        </Label>
      </div>
      {showError && (
        <p
          id='legal-consent-error'
          role='alert'
          className='text-destructive text-xs'
        >
          {t('Please agree to the legal terms first')}
        </p>
      )}
    </div>
  )
}
