// A refusal or failure of a media API request as it is answered (MGAP-C-107): its cause, the field it names, and its
// message built from the Errors table's string keys, the parent's reason standing for `parent_reason`.
import { failureBody } from '../http/refusal'
import { apiErrorAnswer, errorBody, type OpenAiErrorBody } from './domain/api-errors'
import { apiString } from './api-strings'
import type { FieldRule } from './domain/request-fields'

export interface ApiFailure {
  cause: string
  message: string
  param: string | null
}

export type { FieldRule }

/** The failure of `cause` with its message filled from `values`; `reason` is the parent's reason, if it has one. */
export function apiFailure(
  cause: string,
  values: Record<string, string | number> = {},
  extra: { param?: string | null; reason?: string | null; fields?: FieldRule[] } = {},
): ApiFailure {
  return { cause, message: messageOf(cause, values, extra), param: extra.param ?? null }
}

function messageOf(cause: string, values: Record<string, string | number>, extra: { reason?: string | null; fields?: FieldRule[] }): string {
  if (extra.fields?.length) return extra.fields.map((f) => apiString('mgen.error.field_invalid', { field: f.field, rule: f.rule })).join('; ')
  const parentReason = () => extra.reason ?? failureBody(cause, { machine: String(values.machine ?? '') }).error.reason
  return apiErrorAnswer(cause, 'openai')
    .messageKeys.map((key) => (key === 'parent_reason' ? parentReason() : apiString(key, values)))
    .join(' ')
}

/** A parent category as the API answers it, its fields named by their request names. */
export function parentFailure(category: string, extra: { fields?: FieldRule[]; machine?: string; reason?: string | null }, requestName: (field: string) => string): ApiFailure {
  if (category === 'invalid_input') {
    const fields = (extra.fields ?? []).map((f) => ({ field: requestName(f.field), rule: f.rule }))
    return apiFailure('invalid_input', {}, { fields, param: fields[0]?.field ?? null })
  }
  return apiFailure(category, { machine: extra.machine ?? '' }, { reason: extra.reason })
}

/** The status, headers and body of `failure`. */
export function failureAnswer(failure: ApiFailure): { status: number; headers: Record<string, string>; body: OpenAiErrorBody } {
  const answer = apiErrorAnswer(failure.cause, 'openai')
  const headers: Record<string, string> = answer.marksNoRetry ? { 'x-should-retry': 'false' } : {}
  return { status: answer.status, headers, body: errorBody(answer, failure.message, failure.param) as OpenAiErrorBody }
}
