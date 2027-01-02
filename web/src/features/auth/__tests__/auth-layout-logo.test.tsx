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
import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'

import { DEFAULT_LOGO } from '@/lib/constants'

import { AuthLayout } from '../auth-layout'

const mocks = vi.hoisted(() => ({ logo: '' }))

vi.mock('@tanstack/react-router', () => ({
  Link: (props: {
    children: ReactNode
    className?: string
    to: string
    'aria-current'?: 'page'
    search?: { redirect?: string }
  }) => (
    <a
      href={
        props.search?.redirect
          ? `${props.to}?redirect=${props.search.redirect}`
          : props.to
      }
      aria-current={props['aria-current']}
      className={props.className}
    >
      {props.children}
    </a>
  ),
}))

vi.mock('@/hooks/use-system-config', () => ({
  useSystemConfig: () => ({
    systemName: '汇点',
    logo: mocks.logo,
    loading: false,
    logoLoaded: true,
  }),
}))

beforeEach(() => {
  mocks.logo = DEFAULT_LOGO
})

it('places the current form in one main region and keeps the return destination across pages', () => {
  const view = render(
    <AuthLayout entry='sign-in' allowRegistration redirectTo='/console'>
      login
    </AuthLayout>
  )
  expect(screen.getByRole('heading', { name: 'Welcome to 汇点' })).toBeVisible()
  expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
    'aria-current',
    'page'
  )
  expect(screen.getByRole('link', { name: 'Sign up' })).toHaveAttribute(
    'href',
    '/sign-up?redirect=/console'
  )
  expect(screen.getByRole('main')).toHaveTextContent('login')
  expect(screen.queryByText('Low-cost, unified AI API')).toBeNull()
  view.rerender(
    <AuthLayout entry='sign-up' allowRegistration>
      register
    </AuthLayout>
  )
  expect(screen.getByRole('link', { name: 'Sign up' })).toHaveAttribute(
    'aria-current',
    'page'
  )
  expect(screen.getByRole('main')).toHaveTextContent('register')
  view.rerender(<AuthLayout entry='sign-in'>login</AuthLayout>)
  expect(screen.queryByRole('link', { name: 'Sign up' })).toBeNull()
})

it('renders the theme brand mark when no custom logo is configured', () => {
  const view = render(<AuthLayout>form</AuthLayout>)

  expect(
    view.container.querySelector('[data-slot="brand-mark"]')
  ).not.toBeNull()
  expect(view.container.querySelector('img')).toBeNull()
})

it('renders the configured image when a custom logo is set', () => {
  mocks.logo = 'https://example.com/logo.png'
  const view = render(<AuthLayout>form</AuthLayout>)

  expect(view.container.querySelector('[data-slot="brand-mark"]')).toBeNull()
  expect(view.container.querySelector('img')?.getAttribute('src')).toBe(
    'https://example.com/logo.png'
  )
})
