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
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useId } from 'react'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { Button } from '@/components/ui/button'
import {
  Field,
  FieldGroup,
  FieldError,
  FieldLabel,
  FieldDescription,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { getServerErrorMessage } from '@/lib/server-error-message'

import { saveRequestPluginTimeouts } from '../api'
import { useTimeoutForm } from '../lib/use-timeout-form'
import type { RequestPluginTimeouts } from '../types'

export function TimeoutFields(props: {
  state: ReturnType<typeof useTimeoutForm>
  disabled: boolean
}) {
  const { t } = useTranslation()
  const id = useId()
  return (
    <FieldGroup className='gap-2'>
      <FieldGroup className='grid gap-3 sm:grid-cols-2'>
        {(['single', 'total'] as const).map((key) => {
          const invalid = props.state.errors.includes(key)
          return (
            <Field key={key} data-invalid={invalid}>
              <FieldLabel htmlFor={id + key}>
                {key === 'single'
                  ? t('Per HTTP request (s)')
                  : t('Total per hook (s)')}
              </FieldLabel>
              <Input
                type='number'
                id={id + key}
                required
                min={1}
                max={300}
                step={1}
                disabled={props.disabled}
                aria-invalid={invalid}
                aria-describedby={invalid ? `${id}-error` : `${id}-help`}
                {...props.state.form.register(key, { valueAsNumber: true })}
              />
            </Field>
          )
        })}
      </FieldGroup>
      <FieldDescription id={`${id}-help`}>
        {t(
          'Each hook call has a separate time budget for all its HTTP requests.'
        )}
      </FieldDescription>
      {!props.state.valid && (
        <FieldError id={`${id}-error`}>
          {t(
            'Use whole seconds from 1 to 300. Total must be at least the single request timeout.'
          )}
        </FieldError>
      )}
    </FieldGroup>
  )
}

export function TimeoutDialog(props: {
  defaults: RequestPluginTimeouts
  onClose: () => void
}) {
  const { t } = useTranslation()
  const id = useId()
  const state = useTimeoutForm(props.defaults)
  const client = useQueryClient()
  const save = useMutation({
    mutationFn: saveRequestPluginTimeouts,
    meta: { errorToast: false },
    onSuccess: (data) => {
      client.setQueryData(['request-plugin-timeouts'], data)
      props.onClose()
    },
  })
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) props.onClose()
      }}
      title={t('Global timeouts')}
      description={t(
        'Applies to request processing instances without custom timeouts.'
      )}
      contentClassName='sm:max-w-lg'
      footer={
        <>
          <Button
            variant='outline'
            disabled={save.isPending}
            onClick={props.onClose}
          >
            {t('Cancel')}
          </Button>
          <Button
            type='submit'
            form={id}
            disabled={save.isPending || !state.valid}
          >
            {save.isPending ? t('Saving...') : t('Save')}
          </Button>
        </>
      }
    >
      <form
        id={id}
        onSubmit={state.form.handleSubmit((values) => {
          if (state.valid && !save.isPending) save.mutate(values)
        })}
      >
        <TimeoutFields state={state} disabled={save.isPending} />
        {save.isError && (
          <FieldError>{getServerErrorMessage(save.error)}</FieldError>
        )}
      </form>
    </Dialog>
  )
}
