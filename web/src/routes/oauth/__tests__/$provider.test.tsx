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
import { render, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'

import { Route } from '../$provider'

function renderCallback() {
  const Callback = Route.options.component
  expect(Callback).toBeTypeOf('function')
  if (!Callback) throw new Error('OAuth callback route has no component')
  return render(<Callback />)
}

const mocks = vi.hoisted(() => ({
  parentPost: vi.fn(),
  exchange: vi.fn(),
  navigate: vi.fn(),
  provider: 'oidc',
  framed: false,
  handleLoginResult: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: object) => ({ options }),
  useNavigate: () => mocks.navigate,
  useParams: () => ({ provider: mocks.provider }),
  useSearch: () => ({ code: 'the-code', state: 'the-state' }),
}))
vi.mock('@/hooks/use-status', () => ({
  useStatus: () => ({
    status: { oidc_enabled: true },
    loading: false,
    error: null,
  }),
}))
vi.mock('@/features/auth/hooks/use-auth-redirect', () => ({
  useAuthRedirect: () => ({ handleLoginResult: mocks.handleLoginResult }),
}))
vi.mock('@/lib/api', () => ({
  api: { get: mocks.exchange },
}))
vi.mock('@/features/auth/components/oauth-callback-screen', () => ({
  OAuthCallbackScreen: () => null,
}))
vi.mock('sonner', () => ({
  toast: { error: mocks.toastError, success: vi.fn() },
}))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.provider = 'oidc'
  mocks.framed = false
  mocks.handleLoginResult.mockResolvedValue(true)
  mocks.exchange.mockResolvedValue({
    data: { success: true, data: { id: 1 }, message: '' },
  })
  vi.spyOn(window, 'parent', 'get').mockImplementation(() =>
    mocks.framed
      ? ({ postMessage: mocks.parentPost } as unknown as Window)
      : window
  )
})

it('posts a configured OIDC callback to its parent without exchanging it', async () => {
  mocks.framed = true
  renderCallback()

  await waitFor(() => expect(mocks.parentPost).toHaveBeenCalledOnce())
  expect(mocks.parentPost).toHaveBeenCalledWith(
    {
      type: 'oauth:iframe:callback',
      provider: 'oidc',
      code: 'the-code',
      state: 'the-state',
      error: undefined,
      errorDescription: undefined,
    },
    window.location.origin
  )
  expect(mocks.exchange).not.toHaveBeenCalled()
})

it('keeps an unknown provider on the ordinary callback exchange', async () => {
  mocks.framed = true
  mocks.provider = 'unknown'
  renderCallback()

  await waitFor(() => expect(mocks.exchange).toHaveBeenCalledOnce())
  expect(mocks.exchange).toHaveBeenCalledWith(
    '/api/oauth/unknown',
    expect.objectContaining({
      params: expect.objectContaining({ code: 'the-code', state: 'the-state' }),
    })
  )
  expect(mocks.parentPost).not.toHaveBeenCalled()
})

it('keeps a top-level OIDC callback on the ordinary exchange', async () => {
  renderCallback()

  await waitFor(() => expect(mocks.exchange).toHaveBeenCalledOnce())
  expect(mocks.parentPost).not.toHaveBeenCalled()
})
