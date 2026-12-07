/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version).

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { handleServerError } from '@/lib/handle-server-error'
import { AuthOperationError } from '@/lib/secure-verification'
import {
  createServerError,
  getServerErrorMessage,
  getServerErrorMessageKey,
} from '@/lib/server-error-message'

import { exchangeOAuthCallback } from '../api'
import type { OAuthIframeCallback } from '../lib/oauth-iframe'
import { useAuthRedirect } from './use-auth-redirect'

/**
 * Finish a login whose callback was posted back by an embedded authorization
 * frame. The caller has already verified the message; this only reports the
 * provider's answer and performs the same exchange as the top-level callback.
 *
 * Every failure is reported here and the promise resolves instead of
 * rejecting. The caller shows the returned failure message in place of the
 * frame; it is already reported as a toast here, so the caller must not report
 * it a second time.
 */
export type EmbeddedOAuthOutcome =
  | { completed: true }
  | { completed: false; message: string }

export function useEmbeddedOAuthCompletion() {
  const { t } = useTranslation()
  const { handleLoginResult } = useAuthRedirect()

  return async (
    callback: OAuthIframeCallback,
    redirectTo?: string
  ): Promise<EmbeddedOAuthOutcome> => {
    try {
      if (callback.error) {
        throw new AuthOperationError(
          callback.errorDescription || callback.error
        )
      }
      if (!callback.code) {
        throw new AuthOperationError(t('Missing code'))
      }
      const response = await exchangeOAuthCallback(callback.provider, {
        code: callback.code,
        state: callback.state,
      })
      if (!response.success) {
        const messageKey = getServerErrorMessageKey(response)
        throw createServerError(
          response,
          messageKey ? t(messageKey) : response.message || t('OAuth failed')
        )
      }
      if (await handleLoginResult(response.data, redirectTo)) {
        toast.success(t('Signed in successfully!'))
      }
      return { completed: true }
    } catch (error: unknown) {
      // Includes a rejected `handleLoginResult`: the sign-in did not complete.
      const failure = AuthOperationError.from(error, t('OAuth failed'))
      handleServerError(failure)
      return { completed: false, message: getServerErrorMessage(failure) }
    }
  }
}
