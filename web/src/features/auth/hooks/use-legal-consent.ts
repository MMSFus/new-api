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
import { useRef, useState } from 'react'

import type { SystemStatus } from '../types'

/** Only a user action accepts the terms. Loading settings must never opt a user in. */
export function useLegalConsent(status: SystemStatus | null) {
  const checkboxRef = useRef<HTMLElement>(null)
  const [acceptedTerms, setAcceptedTerms] = useState<string>()
  const terms = [
    status?.user_agreement_enabled && 'agreement',
    status?.privacy_policy_enabled && 'privacy',
  ]
    .filter(Boolean)
    .join(',')
  const agreed = acceptedTerms === terms
  const [showError, setShowError] = useState(false)
  const pending = Boolean(terms) && !agreed
  return {
    pending,
    requireConsent() {
      if (!pending) return true
      setShowError(true)
      checkboxRef.current?.focus()
      return false
    },
    consentProps: {
      status,
      checkboxRef,
      checked: agreed,
      showError: pending && showError,
      onCheckedChange(value: boolean) {
        setAcceptedTerms(value ? terms : undefined)
        setShowError(false)
      },
    },
  }
}
