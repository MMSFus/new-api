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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createInstance } from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import zh from '@/i18n/locales/zh.json'
import { api } from '@/lib/api'
import { ROLE } from '@/lib/roles'
import { useAuthStore } from '@/stores/auth-store'

import { BillingHistoryDialog } from '../components/dialogs/billing-history-dialog'
import type { TopupRecord } from '../types'

const i18n = createInstance()
const order: TopupRecord = {
  id: 1,
  user_id: 42,
  trade_no: 'pancake-1',
  amount: 10,
  money: 10,
  currency: 'USD',
  create_time: 1,
  status: 'success',
  payment_method: 'waffo_pancake',
  payment_provider: 'waffo_pancake',
}
const quote = { mode: 'self', amount: '7.50', quota: 3750000 } as const
const pending = {
  state: 'review',
  reference: 'req-1',
  requested_at: 1718359800,
  reason: 'Unused credit',
  amount: '7.50',
  quota: 3750000,
} as const

beforeEach(async () => {
  await i18n.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: false,
    nsSeparator: false,
    resources: { en, zh },
    interpolation: { escapeValue: false },
  })
})

afterEach(() => {
  useAuthStore.getState().auth.reset()
  vi.restoreAllMocks()
})

function history(
  items: TopupRecord[],
  options: { admin?: boolean; email?: string } = {}
) {
  const id = options.admin ? 7 : 42
  useAuthStore.getState().auth.setUser({
    id,
    role: options.admin ? ROLE.ADMIN : ROLE.USER,
    username: 'viewer',
  })
  const get = vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: { items, total: items.length } },
  })
  const post = vi.spyOn(api, 'post').mockResolvedValue({
    data: { success: true, data: { state: 'processing' } },
  })
  const refresh = vi.fn(async () => {})
  const user = userEvent.setup()
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient()}>
        <BillingHistoryDialog
          open
          userId={id}
          onOpenChange={vi.fn()}
          supportEmail={options.email}
          onWalletChange={refresh}
        />
      </QueryClientProvider>
    </I18nextProvider>
  )
  return { user, get, post, refresh }
}

it('confirms the original-currency amount and refreshes the wallet and history after submission', async () => {
  const { user, get, post, refresh } = history([
    { ...order, refund_offer: quote },
  ])
  const name = 'Refund unused credit'
  await user.click(await screen.findByRole('button', { name }))
  const dialog = within(await screen.findByRole('alertdialog'))
  expect(dialog.getByText(/7\.50/)).toBeVisible()
  expect(dialog.queryByRole('textbox')).not.toBeInTheDocument()
  expect(post).not.toHaveBeenCalled()
  get.mockResolvedValueOnce({
    data: {
      success: true,
      data: {
        items: [{ ...order, refund: { ...pending, state: 'processing' } }],
        total: 1,
      },
    },
  })
  await user.click(dialog.getByRole('button', { name }))
  expect(await screen.findByText('Refund processing')).toBeVisible()
  expect(post).toHaveBeenCalledWith('/api/user/waffo-pancake/refund', {
    trade_no: order.trade_no,
    offer: quote,
    reason: '',
  })
  expect(refresh).toHaveBeenCalledOnce()
  expect(
    screen.queryByRole('button', { name: 'Approve refund' })
  ).not.toBeInTheDocument()
})

it('requires a non-blank reason for the review window and sends the trimmed input', async () => {
  const offer = { ...quote, mode: 'review' } as const
  const { user, post } = history([{ ...order, refund_offer: offer }])
  const name = 'Request refund'
  await user.click(await screen.findByRole('button', { name }))
  const dialog = within(await screen.findByRole('alertdialog'))
  const confirm = dialog.getByRole('button', { name })
  const reason = dialog.getByRole('textbox', { name: 'Refund reason' })
  expect(reason).toBeRequired()
  expect(reason).toHaveAttribute('maxlength', '500')
  await user.type(reason, '   ')
  expect(confirm).toBeDisabled()
  await user.type(reason, '未使用')
  await user.tab()
  await user.click(confirm)
  expect(post).toHaveBeenCalledWith('/api/user/waffo-pancake/refund', {
    trade_no: order.trade_no,
    offer,
    reason: '未使用',
  })
})

it('confirms the recipient and unused amount before issuing a direct refund', async () => {
  const offer = {
    ...quote,
    mode: 'admin',
    previous_reference: 'failed-1',
  } as const
  const { user, get, post, refresh } = history(
    [
      {
        ...order,
        refund_offer: offer,
        refund: { state: 'failed', reference: 'failed-1' },
      },
    ],
    { admin: true }
  )
  const name = 'Refund user'
  await user.click(await screen.findByRole('button', { name }))
  const dialog = within(await screen.findByRole('alertdialog'))
  expect(dialog.getByText(/User ID · 42/)).toBeVisible()
  expect(dialog.getByText(order.trade_no)).toBeVisible()
  expect(dialog.getByText(/7\.50/)).toBeVisible()
  expect(dialog.getByText(/user will see your reason/)).toBeVisible()
  const reason = dialog.getByRole('textbox', { name: 'Refund reason' })
  const confirm = dialog.getByRole('button', { name })
  await user.type(reason, '   ')
  expect(confirm).toBeDisabled()
  await user.type(reason, 'Duplicate purchase ')
  expect(post).not.toHaveBeenCalled()
  get.mockResolvedValueOnce({
    data: {
      success: true,
      data: {
        items: [{ ...order, refund: { ...pending, state: 'processing' } }],
        total: 1,
      },
    },
  })
  await user.click(confirm)
  expect(await screen.findByText('Refund processing')).toBeVisible()
  expect(post).toHaveBeenCalledOnce()
  expect(post).toHaveBeenCalledWith('/api/user/topup/refund/issue', {
    trade_no: order.trade_no,
    offer,
    reason: 'Duplicate purchase',
  })
  expect(refresh).toHaveBeenCalledOnce()
  expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
})

it.each([
  { admin: false, owner: 42 },
  { admin: true, owner: 7 },
])(
  'never offers the admin action on the current wallet (admin=$admin)',
  async ({ admin, owner }) => {
    history(
      [{ ...order, user_id: owner, refund_offer: { ...quote, mode: 'admin' } }],
      { admin }
    )
    expect(await screen.findByText(order.trade_no)).toBeVisible()
    expect(
      screen.queryByRole('button', { name: 'Refund user' })
    ).not.toBeInTheDocument()
  }
)

it('filters the admin queue and requires a rejection reason before releasing the hold', async () => {
  const { user, post, get } = history([{ ...order, refund: pending }], {
    admin: true,
  })
  const filter = await screen.findByRole('button', { name: 'Pending refunds' })
  await user.click(filter)
  expect(filter).toHaveAttribute('aria-pressed', 'true')
  await waitFor(() =>
    expect(get).toHaveBeenCalledWith(expect.stringContaining('refunds=pending'))
  )
  expect(await screen.findByText(/Unused credit/)).toBeVisible()
  expect(screen.getByText(/Submitted ·/)).toBeVisible()
  const name = 'Reject refund'
  await user.click(screen.getByRole('button', { name }))
  const dialog = within(await screen.findByRole('alertdialog'))
  const reject = dialog.getByRole('button', { name })
  expect(reject).toBeDisabled()
  expect(dialog.getByText(/release .* back to the wallet/)).toBeVisible()
  await waitFor(() =>
    expect(dialog.getByRole('button', { name: 'Cancel' })).toHaveFocus()
  )
  await user.type(
    dialog.getByRole('textbox', { name: 'Rejection reason' }),
    'Reason given'
  )
  get.mockResolvedValueOnce({
    data: { success: true, data: { items: [], total: 0 } },
  })
  await user.click(reject)
  expect(await screen.findByText('No pending refunds')).toBeVisible()
  expect(post).toHaveBeenCalledWith('/api/user/topup/refund/review', {
    trade_no: order.trade_no,
    reference: 'req-1',
    decision: 'reject',
    reason: 'Reason given',
  })
})

it('approves the selected request only after confirmation and passes its original reference', async () => {
  const { user, post } = history([{ ...order, refund: pending }], {
    admin: true,
  })
  const name = 'Approve refund'
  await user.click(await screen.findByRole('button', { name }))
  const dialog = within(await screen.findByRole('alertdialog'))
  expect(post).not.toHaveBeenCalled()
  await user.click(dialog.getByRole('button', { name }))
  expect(post).toHaveBeenCalledWith('/api/user/topup/refund/review', {
    trade_no: order.trade_no,
    reference: 'req-1',
    decision: 'approve',
    reason: '',
  })
})

it('requires confirmation before reconciling an approved refund and shows the final result', async () => {
  const { user, post, get } = history(
    [{ ...order, refund: { ...pending, state: 'processing' } }],
    { admin: true }
  )
  const name = 'Check refund status'
  const check = await screen.findByRole('button', { name })
  check.focus()
  await user.keyboard('{Enter}')
  const dialog = within(await screen.findByRole('alertdialog'))
  expect(dialog.getByText(/same reference/)).toBeVisible()
  expect(post).not.toHaveBeenCalled()
  get.mockResolvedValueOnce({
    data: {
      success: true,
      data: {
        items: [{ ...order, refund: { ...pending, state: 'succeeded' } }],
        total: 1,
      },
    },
  })
  post.mockResolvedValueOnce({
    data: { success: true, data: { state: 'succeeded' } },
  })
  await user.click(dialog.getByRole('button', { name }))
  expect(await screen.findByText('Refunded')).toBeVisible()
  expect(post).toHaveBeenCalledWith('/api/user/topup/refund/sync', {
    trade_no: order.trade_no,
    reference: 'req-1',
  })
})

it('refreshes a pending decision without needing to close the dialog', async () => {
  const { user, get, refresh } = history([{ ...order, refund: pending }])
  await screen.findByText('Awaiting refund review')
  get.mockResolvedValueOnce({
    data: {
      success: true,
      data: {
        items: [
          {
            ...order,
            refund: {
              ...pending,
              state: 'rejected',
              rejection: 'Check order number',
            },
          },
        ],
        total: 1,
      },
    },
  })
  await user.click(screen.getByRole('button', { name: 'Refresh' }))
  expect(await screen.findByText(/Check order number/)).toBeVisible()
  expect(refresh).toHaveBeenCalledOnce()
})

it('keeps the reviewer controls off the administrator’s own request', async () => {
  history([{ ...order, user_id: 7, refund: pending }], { admin: true })
  expect(await screen.findByText('Awaiting refund review')).toBeVisible()
  expect(
    screen.queryByRole('button', { name: /Approve refund|Reject refund/ })
  ).not.toBeInTheDocument()
})

it('shows the rejection and keeps the expired contact guidance usable without a configured email', async () => {
  history([
    {
      ...order,
      refund: { ...pending, state: 'rejected', rejection: 'Duplicate request' },
    },
    { ...order, id: 2, trade_no: 'expired', refund_offer: { mode: 'expired' } },
  ])
  expect(await screen.findByText(/Duplicate request/)).toBeVisible()
  expect(screen.getByText(/More than 14 days/)).toBeVisible()
  expect(screen.getAllByText('Support tickets (in development)')).toHaveLength(
    2
  )
  expect(screen.queryByRole('link')).not.toBeInTheDocument()
  expect(
    screen.queryByRole('button', { name: /Pending refunds|Request refund/ })
  ).not.toBeInTheDocument()
})

it('links the configured support address and encodes the expired order number', async () => {
  history(
    [{ ...order, trade_no: 'order#1', refund_offer: { mode: 'expired' } }],
    { email: 'help@example.org' }
  )
  expect(
    await screen.findByRole('link', { name: 'help@example.org' })
  ).toHaveAttribute('href', 'mailto:help@example.org?subject=order%231')
})

it('excludes normal Waffo and unpaid orders even if there is a stray offer', async () => {
  history([
    {
      ...order,
      payment_provider: 'waffo',
      payment_method: 'waffo',
      refund_offer: quote,
    },
    {
      ...order,
      id: 2,
      trade_no: 'unpaid',
      status: 'pending',
      refund_offer: quote,
    },
  ])
  await screen.findByText('unpaid')
  expect(
    screen.queryByRole('button', {
      name: /Refund unused credit|Request refund/,
    })
  ).not.toBeInTheDocument()
})

it('shows the error and refreshes the committed hold when the submission response is lost', async () => {
  const errorToast = vi.spyOn(toast, 'error')
  const { user, post, refresh } = history([{ ...order, refund_offer: quote }])
  post.mockRejectedValueOnce(new Error('Lost response'))
  const name = 'Refund unused credit'
  await user.click(await screen.findByRole('button', { name }))
  const dialog = within(await screen.findByRole('alertdialog'))
  await user.click(dialog.getByRole('button', { name }))
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce())
  expect(errorToast).toHaveBeenCalledOnce()
  expect(post).toHaveBeenCalledOnce()
})
