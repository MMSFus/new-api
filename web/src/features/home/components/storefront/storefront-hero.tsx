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
import { ArrowRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'

import { HeroTerminalDemo } from '../hero-terminal-demo'

interface StorefrontHeroProps {
  isAuthenticated: boolean
}

/**
 * Home page opener: the site's promise (low price, one unified API) and the
 * next step. Signed-out visitors are sent to sign up or sign in, never to the
 * model list, which stays behind sign-in.
 */
export function StorefrontHero(props: StorefrontHeroProps) {
  const { t } = useTranslation()

  return (
    <section className='gateway-hero relative isolate overflow-hidden px-5 pt-28 pb-14 sm:px-8 lg:pt-36 lg:pb-24'>
      <div className='mx-auto grid max-w-6xl grid-cols-1 items-center gap-12 lg:grid-cols-[1fr_1.04fr] lg:gap-16'>
        <div className='flex min-w-0 flex-col items-start'>
          <div
            aria-hidden='true'
            className='text-primary mb-6 flex items-center gap-3 font-mono text-xs font-semibold tracking-wider'
          >
            <span className='bg-primary h-px w-9' />
            POST /v1/chat/completions
          </div>
          <h1 className='text-[clamp(2.5rem,5.3vw,4.75rem)] leading-[1.08] font-semibold tracking-[-0.045em] text-balance'>
            {t('Low-cost, unified AI API')}
          </h1>
          <p className='text-muted-foreground mt-6 max-w-lg text-base leading-relaxed text-pretty md:text-lg'>
            {t(
              'One API key for OpenAI, Claude, Gemini and more. Works with the OpenAI format, and you only pay for what you use.'
            )}
          </p>

          <div className='mt-8 flex flex-wrap items-center gap-3'>
            {props.isAuthenticated ? (
              <>
                <Button
                  className='group h-12 rounded-full px-6'
                  render={<Link to='/dashboard' />}
                >
                  {t('Go to Dashboard')}
                  <ArrowRight
                    className='size-4 transition-transform group-hover:translate-x-0.5'
                    aria-hidden='true'
                  />
                </Button>
                <Button
                  variant='outline'
                  className='h-12 rounded-full px-6'
                  render={<Link to='/pricing' />}
                >
                  {t('Model Square')}
                </Button>
              </>
            ) : (
              <>
                <Button
                  className='group h-12 rounded-full px-6'
                  render={<Link to='/sign-up' />}
                >
                  {t('Get Started')}
                  <ArrowRight
                    className='size-4 transition-transform group-hover:translate-x-0.5'
                    aria-hidden='true'
                  />
                </Button>
                <Button
                  variant='outline'
                  className='h-12 rounded-full px-6'
                  render={<Link to='/sign-in' />}
                >
                  {t('Sign in')}
                </Button>
              </>
            )}
          </div>
        </div>

        <div className='terminal-stage relative min-w-0'>
          <HeroTerminalDemo />
        </div>
      </div>
    </section>
  )
}
