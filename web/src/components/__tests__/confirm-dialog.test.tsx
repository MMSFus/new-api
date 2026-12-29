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
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'

import { ConfirmDialog } from '../confirm-dialog'

it('focuses cancel and keeps a destructive confirmation open after a backdrop press', async () => {
  const handleConfirm = vi.fn()
  const onOpenChange = vi.fn()
  render(
    <ConfirmDialog
      open
      destructive
      title='Remove project'
      desc='This cannot be undone.'
      confirmText='Remove'
      handleConfirm={handleConfirm}
      onOpenChange={onOpenChange}
    />
  )
  const popup = await screen.findByRole('alertdialog')
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()
  )
  const overlay = document.querySelector('[data-slot="alert-dialog-overlay"]')
  if (!overlay) throw new Error('Missing backdrop')
  fireEvent.pointerDown(overlay)
  expect(popup).toHaveAttribute('data-attention')
  expect(onOpenChange).not.toHaveBeenCalled()
  expect(handleConfirm).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
  expect(handleConfirm).toHaveBeenCalledTimes(1)
})

it('blocks repeat confirmation while the operation is busy', async () => {
  const handleConfirm = vi.fn()
  render(
    <ConfirmDialog
      open
      isLoading
      title='Save'
      desc='Saving changes'
      handleConfirm={handleConfirm}
      onOpenChange={vi.fn()}
    />
  )
  const submit = await screen.findByRole('button', { name: 'Continue' })
  expect(submit).toHaveAttribute('aria-busy', 'true')
  expect(submit).toBeDisabled()
  await userEvent.click(submit)
  expect(handleConfirm).not.toHaveBeenCalled()
})
