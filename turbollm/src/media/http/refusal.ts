// The one failure body of the media routes (MGEN-C-014, MGEN-C-011, MGEN-C-070): a category, the string key of its
// reason as `code`, the reason filled in English, and the fields, capability or machine it names.
import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { FieldFailure } from '../domain/submission'
import { failureReason } from '../domain/failure-reason'
import { fillString } from '../strings'

export interface MediaFailureBody {
  error: {
    category: string
    code: string
    reason: string
    fields?: { field: string; rule: string; reason: string }[]
    capability?: string
    machine?: string
  }
}

const STATUS: Record<string, ContentfulStatusCode> = {
  invalid_input: 400,
  permission_denied: 403,
  not_found: 404,
  queue_full: 429,
  not_configured: 503,
  forward_not_configured: 503,
  forward_unreachable: 503,
  forward_forbidden: 503,
  backend_unreachable: 503,
  backend_start_failed: 503,
  output_too_large: 413,
  output_unsupported: 415,
  mode_not_served: 422,
}

export function failureBody(category: string, extra: { fields?: FieldFailure[]; capability?: string; machine?: string; detail?: string } = {}): MediaFailureBody {
  const { reasonKey, detail } = failureReason(category, extra.detail ?? null)
  const values: Record<string, string> = { detail: detail ?? '', capability: extra.capability ?? '', machine: extra.machine ?? '' }
  const fields = extra.fields?.map((f) => ({ field: f.field, rule: f.rule, reason: fillString('mgen.error.field_invalid', { field: f.field, rule: f.rule }) }))
  const reason = fields?.length ? fields.map((f) => f.reason).join('; ') : fillString(reasonKey, values)
  return {
    error: {
      category,
      code: reasonKey,
      reason,
      ...(fields ? { fields } : {}),
      ...(extra.capability ? { capability: extra.capability } : {}),
      ...(extra.machine ? { machine: extra.machine } : {}),
    },
  }
}

/** Answers the failure body with the status its category maps to. */
export function refuse(c: Context, category: string, extra: Parameters<typeof failureBody>[1] = {}): Response {
  return c.json(failureBody(category, extra), STATUS[category] ?? 400)
}
