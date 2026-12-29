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
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { HeaderLogo } from '@/components/layout/components/header-logo'
import { Skeleton } from '@/components/ui/skeleton'
import { useSystemConfig } from '@/hooks/use-system-config'

type AuthLayoutProps = {
  children: React.ReactNode
}

export function AuthLayout({ children }: AuthLayoutProps) {
  const { t } = useTranslation()
  const { systemName, logo, loading, logoLoaded } = useSystemConfig()

  return (
    <div className='access-layout relative grid min-h-svh max-w-none lg:grid-cols-[minmax(0,1fr)_minmax(32rem,1fr)]'>
      <Link
        to='/'
        className='absolute top-4 left-4 z-10 flex max-w-[85%] items-center gap-2 transition-opacity hover:opacity-80 sm:top-8 sm:left-8 lg:max-w-[40%]'
      >
        <div className='relative size-8 shrink-0'>
          {loading ? (
            <Skeleton className='absolute inset-0 rounded-full' />
          ) : (
            <HeaderLogo
              src={logo}
              alt={t('Logo')}
              loading={loading}
              logoLoaded={logoLoaded}
              className='size-8 object-cover'
            />
          )}
        </div>
        {loading ? (
          <Skeleton className='h-6 w-24' />
        ) : (
          <h1 className='truncate text-xl font-semibold'>{systemName}</h1>
        )}
      </Link>
      <aside
        aria-hidden='true'
        className='access-art relative hidden overflow-hidden lg:block'
      >
        <div className='absolute inset-x-12 bottom-14 xl:inset-x-20'>
          <p className='max-w-lg text-4xl leading-tight font-semibold tracking-tight text-balance xl:text-5xl'>
            {t('Low-cost, unified AI API')}
          </p>
          <p className='text-muted-foreground mt-5 max-w-md leading-relaxed'>
            {t(
              'One API key for OpenAI, Claude, Gemini and more. Works with the OpenAI format, and you only pay for what you use.'
            )}
          </p>
        </div>
      </aside>
      <div className='flex min-w-0 items-center pt-16 lg:pt-0'>
        <div className='mx-auto flex w-full max-w-[30rem] min-w-0 flex-col justify-center gap-2 px-5 py-10 sm:px-10'>
          {children}
        </div>
      </div>
    </div>
  )
}
