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
import { useQuery } from '@tanstack/react-query'
import i18next from 'i18next'
import { useState, useCallback } from 'react'
import { toast } from 'sonner'

import { useIsAdmin } from '@/hooks/use-admin'
import { useDebounce } from '@/hooks/use-debounce'
import { handleServerError } from '@/lib/handle-server-error'
import { createServerError } from '@/lib/server-error-message'
import { useAuthStore } from '@/stores/auth-store'

import {
  getUserBillingHistory,
  getAllBillingHistory,
  completeOrder,
  isApiSuccess,
} from '../api'

// ============================================================================
// Billing History Hook
// ============================================================================

interface UseBillingHistoryOptions {
  enabled?: boolean
  /** Initial page number */
  initialPage?: number
  /** Initial page size */
  initialPageSize?: number
}

export function useBillingHistory(options: UseBillingHistoryOptions = {}) {
  const { initialPage = 1, initialPageSize = 10, enabled = true } = options
  const [pendingRefunds, setPendingRefunds] = useState(false)
  const isAdmin = useIsAdmin()

  const viewerId = useAuthStore((state) => state.auth.user?.id)
  const [page, setPage] = useState(initialPage)
  const [pageSize, setPageSize] = useState(initialPageSize)
  const [keyword, setKeyword] = useState('')
  const debouncedKeyword = useDebounce(keyword)
  const [completing, setCompleting] = useState(false)

  // Keep review queues separate from personal history and never reuse a
  // previous viewer's offers or refund reasons after a change of account.
  const { data, isFetching, refetch } = useQuery({
    queryKey: [
      'wallet',
      'billing-history',
      viewerId,
      isAdmin,
      pendingRefunds,
      page,
      pageSize,
      debouncedKeyword,
    ],
    enabled: enabled && keyword === debouncedKeyword,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const response = isAdmin
        ? await getAllBillingHistory(
            page,
            pageSize,
            debouncedKeyword,
            pendingRefunds
          )
        : await getUserBillingHistory(page, pageSize, debouncedKeyword)
      if (!isApiSuccess(response) || !response.data) {
        throw createServerError(
          response,
          i18next.t('Failed to load billing history')
        )
      }
      return response.data
    },
  })
  const fetchBillingHistory = useCallback(async () => {
    const result = await refetch()
    if (result.data && page > 1 && result.data.total <= (page - 1) * pageSize) {
      setPage(Math.max(1, Math.ceil(result.data.total / pageSize)))
    }
  }, [page, pageSize, refetch])

  /**
   * Complete a pending order (admin only)
   */
  const handleCompleteOrder = useCallback(
    async (tradeNo: string) => {
      if (!isAdmin) {
        toast.error(i18next.t('Admin access required'))
        return false
      }

      setCompleting(true)
      try {
        const response = await completeOrder({ trade_no: tradeNo })
        if (isApiSuccess(response)) {
          toast.success(i18next.t('Order completed successfully'))
          // Refresh the list
          await fetchBillingHistory()
          return true
        } else {
          handleServerError(response, i18next.t('Failed to complete order'))
          return false
        }
      } catch (error) {
        handleServerError(error, i18next.t('Failed to complete order'))
        return false
      } finally {
        setCompleting(false)
      }
    },
    [isAdmin, fetchBillingHistory]
  )

  const handlePageChange = useCallback((newPage: number) => {
    setPage(newPage)
  }, [])

  const handlePageSizeChange = useCallback((newPageSize: number) => {
    setPageSize(newPageSize)
    setPage(1) // Reset to first page when changing page size
  }, [])

  const handleSearch = useCallback((newKeyword: string) => {
    setKeyword(newKeyword)
    setPage(1) // Reset to first page when searching
  }, [])

  return {
    records: data?.items ?? [],
    total: data?.total ?? 0,
    page,
    pageSize,
    keyword,
    loading: isFetching,
    completing,
    isAdmin,
    handlePageChange,
    handlePageSizeChange,
    handleSearch,
    handleCompleteOrder,
    pendingRefunds,
    togglePendingRefunds: () => {
      setPage(1)
      setPendingRefunds((prev) => !prev)
    },
    refresh: fetchBillingHistory,
  }
}
