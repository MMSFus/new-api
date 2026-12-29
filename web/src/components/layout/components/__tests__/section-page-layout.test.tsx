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
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'

import { Button } from '@/components/ui/button'

import { PageFooterPortal } from '../page-footer'
import { SectionPageLayout } from '../section-page-layout'

it.each([true, false])(
  'keeps heading actions and pagination outside scrolling content with fixedContent=%s',
  async (fixedContent) => {
    const action = vi.fn()
    const title = 'A'.repeat(120)
    render(
      <SectionPageLayout fixedContent={fixedContent} stackActionsOnMobile>
        <SectionPageLayout.Title>{title}</SectionPageLayout.Title>
        <SectionPageLayout.Breadcrumb>
          Organization
        </SectionPageLayout.Breadcrumb>
        <SectionPageLayout.Actions>
          <Button onClick={action}>Create</Button>
        </SectionPageLayout.Actions>
        <SectionPageLayout.Content>
          Records
          <PageFooterPortal>
            <Button>Next page</Button>
          </PageFooterPortal>
        </SectionPageLayout.Content>
      </SectionPageLayout>
    )
    const body = screen.getByText('Records')
    expect(body).toHaveClass(fixedContent ? 'overflow-hidden' : 'overflow-auto')
    expect(screen.getByRole('heading', { name: title })).toHaveClass(
      '[overflow-wrap:anywhere]'
    )
    expect(body).not.toContainElement(
      screen.getByRole('button', { name: 'Next page' })
    )
    expect(body).not.toContainElement(screen.getByText('Organization'))
    await userEvent.click(screen.getByRole('button', { name: 'Create' }))
    expect(action).toHaveBeenCalledOnce()
  }
)

it('reserves readable title width when translated actions would squeeze the heading', () => {
  render(
    <SectionPageLayout>
      <SectionPageLayout.Title>Clés API</SectionPageLayout.Title>
      <SectionPageLayout.Actions>
        <Button>Créer une clé API</Button>
      </SectionPageLayout.Actions>
      <SectionPageLayout.Content>Records</SectionPageLayout.Content>
    </SectionPageLayout>
  )
  const title = screen.getByRole('heading', { name: 'Clés API' })
  expect(title.parentElement).toHaveClass('flex-[1_1_7rem]')
  expect(title.parentElement?.parentElement).toHaveClass('flex-wrap')
})
