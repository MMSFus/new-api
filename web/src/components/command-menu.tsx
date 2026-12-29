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
import { useNavigate } from '@tanstack/react-router'
import { ArrowRight, ChevronRight, Laptop, Moon, Sun } from 'lucide-react'
import React from 'react'
import { useTranslation } from 'react-i18next'

import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command'
import { useSearch } from '@/context/search-provider'
import { useTheme } from '@/context/theme-provider'
import { useSidebarView } from '@/hooks/use-sidebar-view'

export function CommandMenu() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { setTheme } = useTheme()
  const { open, setOpen } = useSearch()
  // Offer the same pages as the sidebar, so search never lists pages the
  // user's role or the sidebar settings hide.
  const { navGroups } = useSidebarView()

  const runCommand = React.useCallback(
    (command: () => unknown) => {
      setOpen(false)
      command()
    },
    [setOpen]
  )

  return (
    <CommandDialog
      title={t('Search')}
      description={t('Type a command or search...')}
      modal
      open={open}
      onOpenChange={setOpen}
    >
      <Command
        label={t('Search')}
        onKeyDownCapture={(event) => {
          if (
            event.nativeEvent.isComposing ||
            event.nativeEvent.keyCode === 229
          ) {
            event.stopPropagation()
          }
        }}
      >
        <CommandInput placeholder={t('Type a command or search...')} />
        <CommandList className='max-h-[min(55dvh,26rem)] min-h-0 overscroll-contain px-1 pb-1'>
          <CommandEmpty>{t('No results found.')}</CommandEmpty>
          {navGroups.map((group) => (
            <CommandGroup key={group.id || group.title} heading={group.title}>
              {group.items.map((navItem) => {
                const Icon = navItem.icon ?? ArrowRight
                if (navItem.url) {
                  return (
                    <CommandItem
                      key={`${navItem.title}-${navItem.url}`}
                      value={navItem.title}
                      keywords={[navItem.url]}
                      onSelect={() => {
                        runCommand(() => navigate({ to: navItem.url }))
                      }}
                    >
                      <div className='bg-muted text-muted-foreground flex size-7 shrink-0 items-center justify-center rounded-lg'>
                        <Icon aria-hidden='true' className='size-4' />
                      </div>
                      {navItem.title}
                    </CommandItem>
                  )
                }

                return navItem.items?.map((subItem) => (
                  <CommandItem
                    key={`${navItem.title}-${subItem.url}`}
                    value={`${navItem.title}-${subItem.url}`}
                    keywords={[subItem.title]}
                    onSelect={() => {
                      runCommand(() => navigate({ to: subItem.url }))
                    }}
                  >
                    <div className='bg-muted text-muted-foreground flex size-7 shrink-0 items-center justify-center rounded-lg'>
                      <Icon aria-hidden='true' className='size-4' />
                    </div>
                    {navItem.title} <ChevronRight /> {subItem.title}
                  </CommandItem>
                ))
              })}
            </CommandGroup>
          ))}
          <CommandSeparator />
          <CommandGroup heading={t('Theme')}>
            <CommandItem onSelect={() => runCommand(() => setTheme('light'))}>
              <Sun /> <span>{t('Light')}</span>
            </CommandItem>
            <CommandItem onSelect={() => runCommand(() => setTheme('dark'))}>
              <Moon className='scale-90' />
              <span>{t('Dark')}</span>
            </CommandItem>
            <CommandItem onSelect={() => runCommand(() => setTheme('system'))}>
              <Laptop />
              <span>{t('System')}</span>
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  )
}
