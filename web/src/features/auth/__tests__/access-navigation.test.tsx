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
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it } from 'vitest'

import { STATUS_QUERY_KEY } from '@/lib/status-query'
import { Route as signInRoute } from '@/routes/(auth)/sign-in'
import { Route as signUpRoute } from '@/routes/(auth)/sign-up'

import { SignIn } from '../sign-in'
import { SignUp } from '../sign-up'
import type { SystemStatus } from '../types'

/** Mount both pages with their search schemas without making a live session request. */
function renderAccess(url: string, settings: SystemStatus = {}) {
  const client = new QueryClient()
  client.setQueryData(STATUS_QUERY_KEY, {
    system_name: 'Huidian',
    register_enabled: true,
    password_login_enabled: true,
    oidc_enabled: true,
    oidc_display_name: 'Moments Auth',
    oidc_client_id: 'app',
    oidc_authorization_endpoint: 'https://accounts.example/authorize',
    user_agreement_enabled: true,
    ...settings,
  })
  const root = createRootRoute()
  const auth = createRoute({ getParentRoute: () => root, id: '(auth)' })
  const signIn = createRoute({
    getParentRoute: () => auth,
    path: 'sign-in',
    component: SignIn,
    validateSearch: signInRoute.options.validateSearch,
  })
  const signUp = createRoute({
    getParentRoute: () => auth,
    path: 'sign-up',
    component: SignUp,
    validateSearch: signUpRoute.options.validateSearch,
  })
  const router = createRouter({
    routeTree: root.addChildren([auth.addChildren([signIn, signUp])]),
    history: createMemoryHistory({ initialEntries: [url] }),
  })
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
  return router
}

it('switches screens by keyboard and preserves the destination without starting authentication', async () => {
  const user = userEvent.setup()
  const router = renderAccess('/sign-in?redirect=%2Fconsole%2Fkeys')
  const nav = await screen.findByRole('navigation', { name: 'Account access' })
  const register = within(nav).getByRole('link', { name: 'Sign up' })
  register.focus()
  await user.keyboard('{Enter}')
  expect(
    await screen.findByRole('button', { name: 'Create a Moments account' })
  ).toBeVisible()
  expect(screen.getByText('Already have a Moments account?')).toBeVisible()
  expect(screen.getByRole('checkbox')).not.toBeChecked()
  expect(document.querySelector('iframe')).toBeNull()
  expect(router.state.location.search).toMatchObject({
    redirect: '/console/keys',
  })
  await user.click(
    within(screen.getByRole('navigation')).getByRole('link', {
      name: 'Sign in',
    })
  )
  expect(
    await screen.findByRole('button', { name: 'Sign in with Moments' })
  ).toBeVisible()
  expect(router.state.location.search).toMatchObject({
    redirect: '/console/keys',
  })
})

it('explains how to link the account after a conflict and lets the user choose the existing account', async () => {
  renderAccess('/sign-in?notice=email-in-use')
  expect(await screen.findByRole('alert')).toHaveTextContent('link Moments')
  await userEvent
    .setup()
    .click(screen.getByRole('button', { name: 'Existing Huidian account' }))
  expect(screen.getByLabelText('Username or Email')).toHaveFocus()
})

it('hides the switch and refuses a direct registration visit in self-use mode', async () => {
  renderAccess('/sign-up', { self_use_mode_enabled: true })
  expect(await screen.findByText('Registration is closed')).toBeVisible()
  expect(screen.queryByRole('navigation')).toBeNull()
  expect(screen.getByRole('link', { name: 'Sign in' })).toBeVisible()
  expect(
    screen.queryByRole('button', { name: 'Create a Moments account' })
  ).toBeNull()
})
