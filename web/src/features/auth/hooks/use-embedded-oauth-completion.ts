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
import { getServerErrorMessageKey } from '@/lib/server-error-message'

import { exchangeOAuthCallback } from '../api'
import type { OAuthIframeCallback } from '../lib/oauth-iframe'
import { useAuthRedirect } from './use-auth-redirect'

/**
 * Finish a login whose callback was posted back by an embedded authorization
 * frame. The caller has already verified the message; this only reports the
 * provider's answer and performs the same exchange as the top-level callback.
 */
export function useEmbeddedOAuthCompletion() {
  const { t } = useTranslation()
  const { handleLoginResult } = useAuthRedirect()

  return async (
    callback: OAuthIframeCallback,
    redirectTo?: string
  ): Promise<void> => {
    if (callback.error) {
      handleServerError(
        new AuthOperationError(callback.errorDescription || callback.error),
        t('OAuth failed')
      )
      return
    }
    if (!callback.code) {
      toast.error(t('Missing code'))
      return
    }
    try {
      const response = await exchangeOAuthCallback(callback.provider, {
        code: callback.code,
        state: callback.state,
      })
      if (response.success) {
        if (await handleLoginResult(response.data, redirectTo)) {
          toast.success(t('Signed in successfully!'))
        }
        return
      }
      const messageKey = getServerErrorMessageKey(response)
      handleServerError(
        response,
        messageKey ? t(messageKey) : response.message || t('OAuth failed')
      )
    } catch (error: unknown) {
      handleServerError(AuthOperationError.from(error, t('OAuth failed')))
    }
  }
}
