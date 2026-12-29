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
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'

import { SearchBar } from '../components/search-bar'

it('leaves Escape to the input method and releases focus on the next independent Escape', async () => {
  const onClear = vi.fn()
  render(<SearchBar value='模型' onChange={vi.fn()} onClear={onClear} />)
  const input = screen.getByRole('textbox', { name: 'Search models' })
  fireEvent.keyDown(document, { ctrlKey: true, key: 'k' })
  expect(input).toHaveFocus()
  fireEvent.keyDown(input, { key: 'Escape', isComposing: true })
  expect(input).toHaveFocus()
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(input).not.toHaveFocus()
  await userEvent.click(screen.getByRole('button', { name: 'Clear search' }))
  expect(onClear).toHaveBeenCalledOnce()
})

it('keeps candidate text visible without filtering the catalog until composition ends', () => {
  const onChange = vi.fn()
  render(<SearchBar value='' onChange={onChange} onClear={vi.fn()} />)
  const input = screen.getByRole('textbox')
  fireEvent.compositionStart(input)
  fireEvent.change(input, { target: { value: 'mo' } })
  expect(input).toHaveValue('mo')
  expect(onChange).not.toHaveBeenCalled()
  fireEvent.compositionEnd(input, { target: { value: '模' } })
  expect(onChange).toHaveBeenCalledWith('模')
})
