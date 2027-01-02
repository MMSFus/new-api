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
import { buttonVariants } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { tabsListVariants } from '@/components/ui/tabs'
import { useSystemConfig } from '@/hooks/use-system-config'
import { cn } from '@/lib/utils'

type AuthLayoutProps = {
  children: React.ReactNode
  entry?: 'sign-in' | 'sign-up'
  allowRegistration?: boolean
  redirectTo?: string
}

export function AuthLayout({
  children,
  entry,
  allowRegistration,
  redirectTo,
}: AuthLayoutProps) {
  const { t } = useTranslation()
  const { systemName, logo, loading, logoLoaded } = useSystemConfig()

  return (
    <div
      className={cn(
        'access-layout relative grid min-h-svh max-w-none',
        entry
          ? 'access-entry isolate items-center px-5 pt-20 pb-10'
          : 'lg:grid-cols-[minmax(0,1fr)_minmax(32rem,1fr)]'
      )}
    >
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
      {entry ? (
        <>
          <div
            aria-hidden='true'
            className='access-art pointer-events-none absolute inset-0 -z-10 overflow-hidden'
          />
          <main className='sm:bg-background mx-auto grid w-full max-w-[26rem] min-w-0 grid-cols-1 gap-5 sm:rounded-2xl sm:border sm:p-9 sm:shadow-lg'>
            <h2 className='text-center text-[1.65rem] font-semibold tracking-tight [overflow-wrap:anywhere]'>
              {t('Welcome to {{name}}', { name: systemName })}
            </h2>
            {allowRegistration && (
              <nav
                aria-label={t('Account access')}
                className={cn(
                  tabsListVariants(),
                  'grid w-full grid-cols-2 p-1'
                )}
              >
                {(['sign-in', 'sign-up'] as const).map((page) => (
                  <Link
                    key={page}
                    to={page === 'sign-in' ? '/sign-in' : '/sign-up'}
                    search={redirectTo ? { redirect: redirectTo } : {}}
                    aria-current={entry === page ? 'page' : undefined}
                    className={cn(
                      buttonVariants({ variant: 'ghost' }),
                      'h-11',
                      entry === page
                        ? 'bg-background text-foreground shadow-sm hover:bg-background'
                        : 'text-muted-foreground'
                    )}
                  >
                    {page === 'sign-in' ? t('Sign in') : t('Sign up')}
                  </Link>
                ))}
              </nav>
            )}
            {!allowRegistration && entry === 'sign-up' && (
              <Link
                to='/sign-in'
                search={redirectTo ? { redirect: redirectTo } : {}}
                className={buttonVariants({ variant: 'link' })}
              >
                {t('Sign in')}
              </Link>
            )}
            {children}
          </main>
        </>
      ) : (
        <>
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
        </>
      )}
    </div>
  )
}
