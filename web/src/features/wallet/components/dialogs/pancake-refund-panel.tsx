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
import { useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/confirm-dialog'
import { StatusBadge } from '@/components/status-badge'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { toIntlLocale } from '@/i18n/languages'
import {
  formatQuotaWithCurrency,
  formatSettlementCurrencyAmount,
} from '@/lib/currency'
import { handleServerError } from '@/lib/handle-server-error'

import { isApiSuccess, updatePancakeRefund } from '../../api'
import { formatTimestamp } from '../../lib/billing'
import type { RefundAction, TopupRecord } from '../../types'

type RefundPanelProps = {
  record: TopupRecord
  isOwner: boolean
  canReview: boolean
  supportEmail?: string
  onChanged: () => Promise<void>
}

/** A single record owns its confirmation so a history refresh drops stale offers. */
export function PancakeRefundPanel(props: RefundPanelProps) {
  const { t, i18n } = useTranslation()
  const [action, setAction] = useState<RefundAction | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const reasonId = useId()
  const record = props.record
  const refund = record.refund
  const offer = record.refund_offer
  const state = refund?.state
  const review = offer?.mode === 'review'
  const canIssue = props.canReview && offer?.mode === 'admin'
  const canRespond =
    props.isOwner &&
    state === 'awaiting_user' &&
    refund?.admin_mode === 'request'
  const deciding =
    canRespond || (props.canReview && state === 'review' && !refund?.admin_mode)
  const issuing = action === 'force' || action === 'request'
  const eligible =
    (!state || state === 'failed') &&
    (canIssue || (props.isOwner && (offer?.mode === 'self' || review)))
  const inputRequired =
    issuing || action === 'reject' || (action === 'self' && review)
  const showSupport =
    offer?.mode === 'expired' ||
    offer?.mode === 'support' ||
    state === 'rejected'
  if (!state && !offer) return null

  const statuses = {
    review: t('Awaiting refund review'),
    awaiting_user: props.isOwner
      ? t('Awaiting your confirmation')
      : t('Awaiting user confirmation'),
    processing: t('Refund processing'),
    succeeded: t('Refunded'),
    failed: t('Refund failed. Credit released.'),
    rejected: t('Refund rejected. Credit released.'),
  }
  const labels = {
    self: review ? t('Request refund') : t('Refund unused credit'),
    request: t('Request refund'),
    force: t('Force refund'),
    approve: canRespond ? t('Accept refund') : t('Approve refund'),
    reject: t('Reject refund'),
    sync: t('Check refund status'),
  }
  const locale = toIntlLocale(i18n.resolvedLanguage || i18n.language)
  const money = formatSettlementCurrencyAmount(
    Number(offer?.amount ?? refund?.amount),
    record.currency ?? '',
    { locale }
  )
  const quota = formatQuotaWithCurrency(offer?.quota ?? refund?.quota ?? 0, {
    locale,
    digitsLarge: 6,
    digitsSmall: 8,
    abbreviate: false,
  })
  const detail = t('Refund {{money}} for {{quota}} of unused credit.', {
    money,
    quota,
  })
  const close = () => {
    setAction(null)
    setReason('')
  }
  const submit = async (choice: RefundAction) => {
    if (sending.current) return
    sending.current = true
    setBusy(true)
    try {
      const response = await updatePancakeRefund(record, choice, reason.trim())
      const result = response.data?.state
      if (!isApiSuccess(response) || !result) {
        handleServerError(response, t('Could not update refund'))
      } else if (result === 'failed') {
        toast.error(statuses.failed)
      } else {
        toast.success(statuses[result])
      }
    } catch (error) {
      handleServerError(error, t('Could not update refund'))
    } finally {
      close()
      // Even a failed HTTP response can follow a committed reservation.
      try {
        await props.onChanged()
      } catch (error) {
        handleServerError(error, t('Failed to load billing history'))
      } finally {
        sending.current = false
        setBusy(false)
      }
    }
  }

  return (
    <div className='mt-3 space-y-2 border-t pt-3 text-sm'>
      {state && (
        <div className='flex flex-wrap items-center gap-2'>
          <StatusBadge
            label={statuses[state]}
            variant={state === 'succeeded' ? 'success' : 'neutral'}
            copyable={false}
          />
          {refund?.amount && !eligible && (
            <span className='font-medium tabular-nums'>{money}</span>
          )}
          {refund?.requested_at && (
            <span className='text-muted-foreground text-xs'>
              {t('Submitted')} · {formatTimestamp(refund.requested_at)}
            </span>
          )}
        </div>
      )}
      {refund?.reason && (
        <p className='wrap-anywhere whitespace-pre-wrap'>
          {refund.admin_mode ? t('Administrator’s reason') : t('Refund reason')}
          {' · '}
          {refund.reason}
        </p>
      )}
      {refund?.rejection && (
        <p className='wrap-anywhere whitespace-pre-wrap'>
          {t('Rejection reason')}
          {' · '}
          {refund.rejection}
        </p>
      )}
      {(state === 'review' ||
        state === 'awaiting_user' ||
        state === 'processing') && (
        <p className='text-muted-foreground text-xs'>
          {t('{{quota}} of credit is on hold.', { quota })}
        </p>
      )}
      {canRespond && (
        <p className='text-muted-foreground text-xs'>
          {t(
            'Accept to receive a refund to your original payment method. Reject to keep your credit.'
          )}
        </p>
      )}
      {eligible && (
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <div className='min-w-0 space-y-1'>
            <p className='font-medium'>{detail}</p>
            {!canIssue && (
              <p className='text-muted-foreground text-xs'>
                {review
                  ? t(
                      'After 72 hours, you can request a review up to 14 days after payment.'
                    )
                  : t(
                      'Self-service refunds are available for 72 hours after payment.'
                    )}
              </p>
            )}
          </div>
          <div className='flex flex-wrap justify-end gap-2'>
            <Button
              size='sm'
              variant='outline'
              onClick={() => setAction(canIssue ? 'request' : 'self')}
              disabled={busy}
            >
              {canIssue ? labels.request : labels.self}
            </Button>
            {canIssue && (
              <Button
                size='sm'
                variant='destructive'
                onClick={() => setAction('force')}
                disabled={busy}
              >
                {labels.force}
              </Button>
            )}
          </div>
        </div>
      )}
      {offer?.mode === 'empty' && (
        <p className='text-muted-foreground text-xs'>
          {t('No unused credit remains on this top-up.')}
        </p>
      )}
      {offer?.mode === 'small' && (
        <p className='text-muted-foreground text-xs'>
          {t('The remaining credit is below the smallest refundable amount.')}
        </p>
      )}
      {showSupport && (
        <div className='text-muted-foreground flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs'>
          {offer?.mode === 'expired' && (
            <span>{t('More than 14 days have passed since payment.')}</span>
          )}
          <span>{t('Email support with your order number.')}</span>
          {props.supportEmail && (
            <a
              className='text-primary wrap-anywhere underline'
              href={`mailto:${props.supportEmail}?subject=${encodeURIComponent(record.trade_no)}`}
            >
              {props.supportEmail}
            </a>
          )}
          <span>{t('Support tickets (in development)')}</span>
        </div>
      )}
      {deciding && (
        <div className='flex flex-wrap justify-end gap-2'>
          <Button
            variant='outline'
            size='sm'
            disabled={busy}
            onClick={() => setAction('reject')}
          >
            {labels.reject}
          </Button>
          <Button
            size='sm'
            disabled={busy}
            onClick={() => setAction('approve')}
          >
            {labels.approve}
          </Button>
        </div>
      )}
      {props.canReview && state === 'processing' && (
        <Button
          variant='outline'
          size='sm'
          disabled={busy}
          onClick={() => setAction('sync')}
        >
          {labels.sync}
        </Button>
      )}
      {action && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) close()
          }}
          title={labels[action]}
          desc={
            <div className='space-y-2'>
              {issuing && (
                <p className='font-medium'>
                  {t('User ID')} · {record.user_id}
                </p>
              )}
              <p className='font-mono text-xs wrap-anywhere'>
                {record.trade_no}
              </p>
              <p>
                {action === 'reject'
                  ? t(
                      'Rejecting this request will release {{quota}} back to the wallet.',
                      { quota }
                    )
                  : detail}
              </p>
              {action === 'sync' && (
                <p>
                  {t(
                    'If no channel record is found, the original refund may be retried with the same reference.'
                  )}
                </p>
              )}
              {action === 'force' && (
                <>
                  <p>
                    {t(
                      'Funds will go back to the original payment method without user approval. The user will see your reason.'
                    )}
                  </p>
                  <p>
                    {t(
                      'The unused credit will be held until the refund is resolved. If the refund fails, it will be released.'
                    )}
                  </p>
                </>
              )}
              {action === 'request' && (
                <p>
                  {t(
                    'The user will see your reason. A refund is sent only after the user agrees.'
                  )}
                </p>
              )}
              {(action === 'request' || action === 'self') && (
                <p>
                  {t(
                    'This credit will be held until the refund is resolved. Rejected or failed requests release the credit.'
                  )}
                </p>
              )}
              {(action === 'self' || action === 'approve') && (
                <p>
                  {t(
                    'Approved refunds go back to the original payment method.'
                  )}
                </p>
              )}
            </div>
          }
          confirmText={labels[action]}
          handleConfirm={() => void submit(action)}
          isLoading={busy}
          disabled={inputRequired && !reason.trim()}
          destructive={action !== 'sync'}
        >
          {inputRequired && (
            <div className='space-y-2'>
              <Label htmlFor={reasonId}>
                {action === 'reject'
                  ? t('Rejection reason')
                  : t('Refund reason')}
              </Label>
              <Textarea
                id={reasonId}
                required
                maxLength={500}
                value={reason}
                disabled={busy}
                onChange={(event) => setReason(event.target.value)}
              />
            </div>
          )}
        </ConfirmDialog>
      )}
    </div>
  )
}
