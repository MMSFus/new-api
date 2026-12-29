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
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, expect, test, vi } from 'vitest'

import { api } from '@/lib/api'

import { SettingsPageProvider } from '../../components/settings-page-context'
import { SSRFSection } from '../ssrf-section'

function Fixture() {
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  return (
    <>
      <div ref={setContainer} />
      <SettingsPageProvider actionsContainer={container}>
        <SSRFSection
          defaultValues={{
            'fetch_setting.enable_ssrf_protection': true,
            'fetch_setting.allow_private_ip': false,
            'fetch_setting.domain_filter_mode': false,
            'fetch_setting.ip_filter_mode': false,
            'fetch_setting.domain_list': [],
            'fetch_setting.ip_list': [],
            'fetch_setting.allowed_ports': ['443', '8000-9000'],
            'fetch_setting.apply_ip_filter_for_domain': true,
          }}
        />
      </SettingsPageProvider>
    </>
  )
}

function renderSettings() {
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Fixture />
    </QueryClientProvider>
  )
  return {
    put,
    ports: screen.getByRole('textbox', { name: 'Allowed Ports' }),
    save: screen.getByRole('button', { name: 'Save SSRF settings' }),
  }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

test('changing another setting leaves saved port ranges untouched', async () => {
  const { put, ports, save } = renderSettings()
  expect(ports).toHaveValue('443,8000-9000')
  await userEvent.click(
    screen.getByRole('switch', { name: 'Allow Private IPs' })
  )
  await userEvent.click(save)
  await waitFor(() => expect(put).toHaveBeenCalledTimes(1))
  expect(put).toHaveBeenCalledWith('/api/option/', {
    key: 'fetch_setting.allow_private_ip',
    value: true,
  })
})

test.each([
  ['1, 443, 8000 - 9000, 65535', ['1', '443', '8000-9000', '65535']],
  ['', []],
] as const)('saves "%s" as a list of port strings', async (value, expected) => {
  const { put, ports, save } = renderSettings()
  fireEvent.change(ports, { target: { value } })
  await userEvent.click(save)
  await waitFor(() =>
    expect(put).toHaveBeenCalledWith('/api/option/', {
      key: 'fetch_setting.allowed_ports',
      value: JSON.stringify(expected),
    })
  )
})

test.each(['0', '65536', '443,80abc', '9000-8000', '80,,443', '80-90-100'])(
  'invalid ports "%s" block all updates and mark the field',
  async (value) => {
    const { put, ports, save } = renderSettings()
    fireEvent.change(ports, { target: { value } })
    await userEvent.click(save)
    await waitFor(() => expect(ports).toHaveAttribute('aria-invalid', 'true'))
    expect(put).not.toHaveBeenCalled()
  }
)
