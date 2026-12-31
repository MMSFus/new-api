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
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createInstance } from 'i18next'
import { useState } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, expect, it, vi } from 'vitest'

import zh from '@/i18n/locales/zh.json'
import { api } from '@/lib/api'

import { SettingsPageProvider } from '../components/settings-page-context'
import { SystemInfoSection } from '../general/system-info-section'

async function renderSite(email?: string) {
  const i18n = createInstance()
  await i18n.init({
    lng: 'zh',
    fallbackLng: false,
    resources: { zh },
    interpolation: { escapeValue: false },
  })
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  })
  const put = vi
    .spyOn(api, 'put')
    .mockResolvedValue({ data: { success: true } })
  const route = createRootRoute({
    component: function Site() {
      const [container, setContainer] = useState<HTMLDivElement | null>(null)
      return (
        <div>
          <div ref={setContainer} />
          <SettingsPageProvider actionsContainer={container}>
            <SystemInfoSection
              defaultValues={{
                SystemName: 'Test',
                SupportEmail: email,
                TaskPublicAddress: '',
                general_setting: { docs_link: '' },
                legal: {},
              }}
            />
          </SettingsPageProvider>
        </div>
      )
    },
  })
  const router = createRouter({
    routeTree: route,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>
  )
  const field = await screen.findByRole('textbox', {
    name: i18n.t('Support email'),
  })
  const save = await screen.findByRole('button', {
    name: i18n.t('Save Changes'),
  })
  return { user: userEvent.setup(), field, save, put }
}

afterEach(() => {
  vi.restoreAllMocks()
})

it('leaves the support address blank until the site operator saves a valid email', async () => {
  const { user, field, save, put } = await renderSite()
  expect(field).toHaveValue('')
  await user.type(field, 'invalid')
  await user.click(save)
  await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'))
  expect(put).not.toHaveBeenCalled()
  await user.clear(field)
  await user.type(field, 'help@example.org')
  await user.click(save)
  await waitFor(() =>
    expect(put).toHaveBeenCalledWith('/api/option/', {
      key: 'SupportEmail',
      value: 'help@example.org',
    })
  )
})

it('clears the support address without replacing it with a default', async () => {
  const { user, field, save, put } = await renderSite('help@example.org')
  expect(field).toHaveValue('help@example.org')
  await user.clear(field)
  await user.click(save)
  await waitFor(() =>
    expect(put).toHaveBeenCalledWith('/api/option/', {
      key: 'SupportEmail',
      value: '',
    })
  )
})
