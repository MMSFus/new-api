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
import { ExternalLink, Loader2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { AuthOperationError } from '@/lib/secure-verification'
import { getServerErrorMessage } from '@/lib/server-error-message'

import type { EmbeddedOAuthOutcome } from '../hooks/use-embedded-oauth-completion'
import { prepareProviderAuthorization } from '../hooks/use-oauth-login'
import {
  readOAuthIframeCallback,
  resolveOAuthIframeUrl,
  type EmbeddedOAuthProvider,
  type OAuthIframeCallback,
} from '../lib/oauth-iframe'

const IFRAME_SANDBOX =
  'allow-forms allow-scripts allow-same-origin allow-popups'

type EmbeddedAuthorizationStatus =
  | { kind: 'consent' }
  | { kind: 'preparing' }
  | { kind: 'ready'; url: string }
  | { kind: 'failed'; message: string; retry: () => void }

export type EmbeddedAuthorizationProps = {
  provider: EmbeddedOAuthProvider
  /** Stop before contacting the provider until the legal terms are accepted. */
  consentGranted: boolean
  disabled: boolean
  redirectTo?: string
  /**
   * Exchanges the callback code and finishes the login. A failure is reported
   * by the completion itself and comes back as its message to show in place.
   */
  onComplete: (
    callback: OAuthIframeCallback,
    redirectTo?: string
  ) => Promise<EmbeddedOAuthOutcome>
  /** Top-level redirect, the honest fallback when the frame cannot show the provider. */
  onContinueInWindow: () => void
  className?: string
}

/**
 * Show a provider's authorization page inline.
 *
 * The iframe never receives an unverified URL: the authorization is prepared
 * first, checked against the configured endpoint's origin, and only then set
 * as `src`. The New API callback page posts the result back to this window;
 * a message is acted on only when its origin, source window, type, provider
 * and AuthFlow state all match the authorization started here.
 *
 * A frame `load` event says nothing about whether the provider allows being
 * framed, so the top-level "Continue in window" button is always offered
 * rather than shown only on a detected failure.
 */
export function EmbeddedAuthorization(props: EmbeddedAuthorizationProps) {
  const { t } = useTranslation()
  const [status, setStatus] = useState<EmbeddedAuthorizationStatus>(
    props.consentGranted ? { kind: 'preparing' } : { kind: 'consent' }
  )
  const iframeRef = useRef<HTMLIFrameElement>(null)
  // The state issued for the current attempt; empty before it is issued and
  // once its callback is being finished.
  const activeState = useRef('')
  const [attempt, setAttempt] = useState(0)
  // Restarting the authorization issues a new state and remounts the frame.
  const retry = () => setAttempt((current) => current + 1)

  useEffect(() => {
    if (!props.consentGranted) {
      setStatus({ kind: 'consent' })
      return
    }
    let active = true
    activeState.current = ''
    setStatus({ kind: 'preparing' })
    void (async () => {
      try {
        const { state, url } = await prepareProviderAuthorization(
          props.provider,
          props.redirectTo,
          { embedded: true }
        )
        const safeUrl = resolveOAuthIframeUrl(
          url,
          props.provider.authorizationEndpoint
        )
        if (!safeUrl) {
          throw new AuthOperationError('Failed to start OIDC login')
        }
        if (!active) return
        activeState.current = state
        setStatus({ kind: 'ready', url: safeUrl })
      } catch (error) {
        if (!active) return
        setStatus({
          kind: 'failed',
          message: getServerErrorMessage(
            AuthOperationError.from(error),
            t('OAuth failed')
          ),
          retry,
        })
      }
    })()
    return () => {
      active = false
      // Do not accept the old frame's code after this attempt was replaced.
      activeState.current = ''
    }
    // The provider is identified by its slug; a re-render must not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.provider.slug, props.consentGranted, attempt])

  // The listener is attached for the whole life of the authorization, not only
  // once the frame is ready: it is the only window in which the callback can
  // arrive, and attaching it late would race the frame's first navigation.
  // Nothing is accepted before a flow exists, because the reader requires the
  // frame's own content window and the exact state issued for it. A failure to
  // finish the sign-in is shown in place of the frame with a way to restart,
  // instead of leaving a spent authorization that can never complete.
  useEffect(() => {
    if (!props.consentGranted) return
    let mounted = true
    const onMessage = (event: MessageEvent<unknown>) => {
      const state = activeState.current
      if (!state) return
      const callback = readOAuthIframeCallback(
        event,
        {
          source: iframeRef.current?.contentWindow ?? null,
          provider: props.provider.slug,
          state,
        },
        window.location.origin
      )
      if (!callback) return
      // The code is spent on this attempt, whatever its outcome.
      activeState.current = ''
      window.removeEventListener('message', onMessage)
      void props
        .onComplete(callback, props.redirectTo)
        .then((outcome) => {
          if (outcome.completed || !mounted) return
          // Already reported by the completion; shown here as well, in place.
          setStatus({ kind: 'failed', message: outcome.message, retry })
        })
        .catch((error: unknown) => {
          if (!mounted) return
          setStatus({
            kind: 'failed',
            message: getServerErrorMessage(
              AuthOperationError.from(error),
              t('OAuth failed')
            ),
            retry,
          })
        })
    }
    window.addEventListener('message', onMessage)
    return () => {
      mounted = false
      window.removeEventListener('message', onMessage)
    }
    // The handler only reads refs and the provider slug, which identify the flow.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.provider.slug, props.consentGranted, attempt])

  const title = t('{{provider}} authorization', {
    provider: props.provider.label,
  })

  return (
    <div className={props.className}>
      <div className='border-border/60 bg-muted/40 overflow-hidden rounded-lg border'>
        {status.kind === 'ready' ? (
          <iframe
            ref={iframeRef}
            title={title}
            src={status.url}
            sandbox={IFRAME_SANDBOX}
            className='h-[420px] w-full sm:h-[520px]'
          />
        ) : (
          <div
            role='status'
            aria-label={title}
            className='flex h-[420px] w-full flex-col items-center justify-center gap-3 p-6 sm:h-[520px]'
          >
            {status.kind === 'consent' && (
              <p className='text-muted-foreground text-center text-sm'>
                {t('Agree to the legal terms to continue with {{provider}}.', {
                  provider: props.provider.label,
                })}
              </p>
            )}
            {status.kind === 'failed' && (
              <Alert variant='destructive' className='w-full max-w-sm'>
                <AlertTitle>{t('OAuth failed')}</AlertTitle>
                <AlertDescription>{status.message}</AlertDescription>
                <Button
                  type='button'
                  variant='outline'
                  disabled={props.disabled}
                  onClick={status.retry}
                >
                  {t('Retry')}
                </Button>
              </Alert>
            )}
            {status.kind === 'preparing' && (
              <>
                <Loader2 className='text-muted-foreground size-5 animate-spin' />
                <Skeleton className='h-32 w-full max-w-sm rounded-lg' />
              </>
            )}
          </div>
        )}
      </div>
      <div className='mt-2 flex justify-center'>
        <Button
          type='button'
          variant='ghost'
          className='text-muted-foreground justify-center gap-1.5'
          disabled={props.disabled}
          onClick={props.onContinueInWindow}
        >
          <ExternalLink className='size-4' aria-hidden='true' />
          {t('Continue in window')}
        </Button>
      </div>
    </div>
  )
}
