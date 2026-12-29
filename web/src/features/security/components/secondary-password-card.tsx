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
import { useQuery } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { Dialog } from '@/components/dialog'
import { PasswordInput } from '@/components/password-input'
import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { Skeleton } from '@/components/ui/skeleton'
import { SecureVerificationDialog } from '@/features/auth/secure-verification'

import {
  getSecondaryStatus,
  updateSecondaryPassword,
  type SecondaryMode,
  type SecondaryAction,
} from '../api'
import { useAccountSecurity } from '../hooks/use-account-security'

export function SecondaryPasswordCard() {
  const { t } = useTranslation()
  const security = useAccountSecurity()
  const status = useQuery({
    queryKey: ['secondary-password', security.sessionKey],
    queryFn: ({ signal }) => getSecondaryStatus(signal),
    retry: false,
  })
  const [action, setAction] = useState<SecondaryAction | null>(null)
  const [mode, setMode] = useState<SecondaryMode>('any')
  const id = useId()
  const options = {
    any: t('Any one enabled method'),
    factor_first: t('Passkey or authenticator, then secondary password'),
    password_first: t('Secondary password, then Passkey or authenticator'),
  }
  const data = status.data
  function open(next: SecondaryAction) {
    setMode(data?.mode ?? 'any')
    setAction(next)
  }
  const needsPassword = action === 'setup' || action === 'change'
  async function save(form: HTMLFormElement) {
    if (!action || !data || security.pending) return
    const fields = new FormData(form)
    const password = String(fields.get('secondary') ?? '')
    if (needsPassword) {
      const length = [...password].length
      if (length < 8 || length > 128) {
        toast.error(t('Password must contain between 8 and 128 characters.'))
        return
      }
      if (password !== fields.get('confirmation')) {
        toast.error(t('Passwords do not match'))
        return
      }
    }
    form.reset()
    setAction(null)
    const result = await security.run(async (signal) => {
      const proof = await security.verify(
        {
          scope: `secondary_password.${action}`,
          title:
            action === 'disable'
              ? t('Disable secondary password?')
              : t('Security verification'),
        },
        signal
      )
      return updateSecondaryPassword(
        action,
        mode,
        password,
        data.password_encryption_enabled,
        proof,
        signal
      )
    })
    if (result) {
      toast.success(t('Settings updated successfully'))
      void status.refetch()
    }
  }
  return (
    <>
      <Card data-card-hover='false' className='gap-0 overflow-hidden py-0'>
        <CardHeader className='p-3 sm:p-5'>
          <CardTitle className='flex flex-wrap items-center gap-2 text-lg tracking-tight sm:text-xl'>
            {t('Secondary password')}
            {data && (
              <StatusBadge
                label={data.enabled ? t('Enabled') : t('Disabled')}
                variant={data.enabled ? 'success' : 'neutral'}
                showDot
                copyable={false}
              />
            )}
          </CardTitle>
          <CardDescription>
            {t('Use a separate password for sign-in and sensitive actions.')}
          </CardDescription>
        </CardHeader>
        <CardContent className='space-y-3 p-3 sm:p-5'>
          {status.isError && (
            <Button variant='outline' onClick={() => void status.refetch()}>
              {t('Retry')}
            </Button>
          )}
          {status.isPending && <Skeleton className='h-9 w-full' />}
          {status.isSuccess && data && (
            <>
              {data.locked && (
                <p role='alert' className='text-destructive text-sm'>
                  {t('Secondary password locked. Try again in 5 minutes.')}
                </p>
              )}
              {data.enabled && <p className='text-sm'>{options[data.mode]}</p>}
              <div className='flex flex-wrap gap-2'>
                {data.enabled ? (
                  <>
                    <Button
                      variant='outline'
                      disabled={security.pending}
                      onClick={() => open('mode')}
                    >
                      {t('Verification order')}
                    </Button>
                    <Button
                      variant='outline'
                      disabled={security.pending}
                      onClick={() => open('change')}
                    >
                      {t('Change Password')}
                    </Button>
                    <Button
                      variant='ghost'
                      disabled={security.pending}
                      onClick={() => open('disable')}
                    >
                      {t('Disable')}
                    </Button>
                  </>
                ) : (
                  <Button
                    disabled={security.pending}
                    onClick={() => open('setup')}
                  >
                    {t('Enable')}
                  </Button>
                )}
              </div>
            </>
          )}
        </CardContent>
      </Card>
      <Dialog
        key={security.sessionKey}
        open={!!action}
        onOpenChange={(visible) => {
          if (!visible) setAction(null)
        }}
        title={
          action === 'disable'
            ? t('Disable secondary password?')
            : t('Secondary password')
        }
        contentClassName='sm:max-w-md'
        footer={
          <>
            <Button variant='outline' onClick={() => setAction(null)}>
              {t('Cancel')}
            </Button>
            <Button
              type='submit'
              form={id}
              disabled={
                security.pending || (action === 'mode' && mode === data?.mode)
              }
              variant={action === 'disable' ? 'destructive' : 'default'}
            >
              {action === 'disable' ? t('Disable') : t('Save')}
            </Button>
          </>
        }
      >
        <form
          id={id}
          className='space-y-4'
          onSubmit={(event) => {
            event.preventDefault()
            void save(event.currentTarget)
          }}
        >
          {action === 'disable' ? (
            <p className='text-sm'>
              {t(
                'Your secondary password and verification order will be removed.'
              )}
            </p>
          ) : (
            <>
              {needsPassword && (
                <>
                  <div className='space-y-2'>
                    <Label htmlFor={`${id}-password`}>
                      {t('Secondary password')}
                    </Label>
                    <PasswordInput
                      id={`${id}-password`}
                      name='secondary'
                      autoComplete='new-password'
                      required
                    />
                    <p className='text-muted-foreground text-xs'>
                      {t(
                        'Use a secondary password different from your sign-in password.'
                      )}
                    </p>
                  </div>
                  <div className='space-y-2'>
                    <Label htmlFor={`${id}-confirm`}>
                      {t('Confirm password')}
                    </Label>
                    <PasswordInput
                      id={`${id}-confirm`}
                      name='confirmation'
                      autoComplete='new-password'
                      required
                    />
                  </div>
                </>
              )}
              <div className='space-y-2'>
                <Label htmlFor={`${id}-mode`}>{t('Verification order')}</Label>
                <NativeSelect
                  className='w-full'
                  id={`${id}-mode`}
                  value={mode}
                  onChange={(event) =>
                    setMode(event.target.value as SecondaryMode)
                  }
                >
                  {Object.entries(options).map(([key, label]) => (
                    <NativeSelectOption key={key} value={key}>
                      {label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                <p className='text-muted-foreground text-xs'>
                  {mode === 'any'
                    ? t(
                        'Two passwords alone are not two-factor authentication.'
                      )
                    : t(
                        'Enable two-factor authentication or a Passkey before requiring both steps.'
                      )}
                </p>
              </div>
            </>
          )}
        </form>
      </Dialog>
      <SecureVerificationDialog {...security.verificationDialogProps} />
    </>
  )
}
