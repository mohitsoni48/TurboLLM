// Each failure category maps to one reason key of the Strings table; backend detail is cut to
// `value:mgen.failure.detail_max_chars` (MGEN-C-014).
import { MGEN_LIMITS } from './values'

export const FAILURE_CATEGORIES = [
  'not_configured',
  'backend_start_failed',
  'backend_unreachable',
  'backend_failed',
  'forward_not_configured',
  'forward_unreachable',
  'forward_forbidden',
  'queue_full',
  'invalid_input',
  'output_unsupported',
  'output_too_large',
  'permission_denied',
] as const
export type FailureCategory = (typeof FAILURE_CATEGORIES)[number]

const REASON_KEYS: Record<string, string> = {
  forward_not_configured: 'mgen.setup.forward_not_configured',
  invalid_input: 'mgen.error.field_invalid',
}

export interface FailureReason {
  reasonKey: string
  /** The backend's own message, kept only for `backend_failed`. */
  detail: string | null
}

export function failureReason(category: string, detail: string | null): FailureReason {
  const reasonKey = REASON_KEYS[category] ?? `mgen.error.${category}`
  if (category !== 'backend_failed' || detail === null) return { reasonKey, detail: null }
  return { reasonKey, detail: detail.slice(0, MGEN_LIMITS.failureDetailMaxChars) }
}

export function isFailureCategory(value: string): value is FailureCategory {
  return (FAILURE_CATEGORIES as readonly string[]).includes(value)
}
