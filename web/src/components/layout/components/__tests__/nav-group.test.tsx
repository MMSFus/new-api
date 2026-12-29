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
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it } from 'vitest'

import { SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar'

import { NavGroup } from '../nav-group'

it('keeps links reachable in icon mode and remembers the group when expanding the sidebar', async () => {
  const user = userEvent.setup()
  const routeTree = createRootRoute({
    component: () => (
      <SidebarProvider defaultOpen>
        <SidebarTrigger aria-label='Navigation' />
        <NavGroup title='Workspace' items={[{ title: 'Overview', url: '/' }]} />
      </SidebarProvider>
    ),
  })
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()
  render(<RouterProvider router={router} />)
  const heading = await screen.findByRole('button', { name: 'Workspace' })
  expect(heading).toHaveAttribute('aria-expanded', 'true')
  heading.focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(screen.queryByRole('link')).toBeNull())
  const trigger = screen.getByRole('button', { name: 'Navigation' })
  await user.click(trigger)
  expect(await screen.findByRole('link', { name: 'Overview' })).toHaveAttribute(
    'href',
    '/'
  )
  await user.click(trigger)
  expect(
    await screen.findByRole('button', { name: 'Workspace' })
  ).toHaveAttribute('aria-expanded', 'false')
  await user.click(screen.getByRole('button', { name: 'Workspace' }))
  expect(await screen.findByRole('link', { name: 'Overview' })).toBeVisible()
})
