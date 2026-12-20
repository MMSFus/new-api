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
import { useForm, useWatch } from 'react-hook-form'
import { z } from 'zod'

import type { RequestPluginTimeouts } from '../types'

const seconds = z.number().int().min(1).max(300)
const schema = z
  .object({ single: seconds, total: seconds })
  .refine((v) => v.total >= v.single, { path: ['total'] })

// The editor previews the same values that will be sent by Save.
export function useTimeoutForm(defaults?: RequestPluginTimeouts) {
  const form = useForm<RequestPluginTimeouts>({ defaultValues: defaults })
  const [single, total] = useWatch({
    control: form.control,
    name: ['single', 'total'],
  })
  const values = { single, total }
  const result = schema.safeParse(values)
  return {
    form,
    values,
    valid: result.success,
    errors: result.error?.issues.map((issue) => issue.path[0]) ?? [],
  }
}
