// The media API's Errors table (MGAP-C-107, MGAP-C-060): one mapping from a refusal or failure cause to its HTTP
// status, envelope, type, code and the string keys of its message, shared by the image and video endpoints and by the
// held text requests. `existing` rows are answered by the gateway or the credential middleware with their own bodies.

export type ApiProtocol = 'openai' | 'anthropic'

export interface ApiErrorAnswer {
  status: number
  envelope: 'openai' | 'anthropic' | 'existing'
  type: string
  code: string | null
  /** String keys of the message, in order; `parent_reason` is the parent's filled reason. */
  messageKeys: string[]
  /** The answer carries `x-should-retry: false`. */
  marksNoRetry: boolean
}

type Row = [status: number, type: string, code: string | null, messageKeys: string[]]

const INVALID = 'invalid_request_error'
const PARENT = ['parent_reason']

const OPENAI_ROWS: Record<string, Row> = {
  invalid_input: [400, INVALID, 'invalid_input', ['mgen.error.field_invalid']],
  invalid_size: [400, INVALID, 'invalid_input', ['mgap.error.invalid_size']],
  invalid_response_format: [400, INVALID, 'invalid_input', ['mgap.error.invalid_response_format']],
  n_unsupported: [400, INVALID, 'unsupported_parameter', ['mgap.error.n_unsupported']],
  unsupported_parameter: [400, INVALID, 'unsupported_parameter', ['mgap.error.unsupported_parameter']],
  invalid_content_type: [400, INVALID, 'invalid_content_type', ['mgap.error.invalid_content_type']],
  invalid_idempotency_key: [400, INVALID, 'invalid_input', ['mgap.error.idempotency_key']],
  not_found: [404, INVALID, 'not_found', ['mgap.error.not_found']],
  method_not_allowed: [405, INVALID, 'method_not_allowed', ['mgap.error.method_not_allowed']],
  cancelled: [409, INVALID, 'cancelled', ['mgap.error.cancelled']],
  video_not_ready: [409, INVALID, 'video_not_ready', ['mgap.error.video_not_ready']],
  queue_full: [429, 'rate_limit_error', 'queue_full', ['mgen.error.queue_full']],
  backend_failed: [502, 'server_error', 'backend_failed', PARENT],
  output_unsupported: [502, 'server_error', 'output_unsupported', PARENT],
  output_too_large: [502, 'server_error', 'output_too_large', PARENT],
  forward_forbidden: [502, 'server_error', 'forward_forbidden', PARENT],
  not_configured: [503, 'server_error', 'not_configured', ['parent_reason', 'mgen.setup.open_settings']],
  backend_start_failed: [503, 'server_error', 'backend_start_failed', PARENT],
  backend_unreachable: [503, 'server_error', 'backend_unreachable', PARENT],
  forward_not_configured: [503, 'server_error', 'forward_not_configured', PARENT],
  forward_unreachable: [503, 'server_error', 'forward_unreachable', PARENT],
  // SF-64: the parent's mode_not_served is answered like the other "cannot serve now" categories.
  mode_not_served: [503, 'server_error', 'mode_not_served', PARENT],
  reload_failed: [503, 'model_not_loaded', 'reload_failed', ['mgen.error.reload_failed']],
}

/** Rows the existing gateway or credential middleware answers with its own body. */
const EXISTING: Record<string, [number, string]> = {
  not_a_json_object: [400, 'invalid_type'],
  no_key_remote: [401, 'unauthorized'],
  permission_denied: [403, 'forbidden'],
  body_over_cap: [413, 'request_too_large'],
}

/** The answer of `cause` over `protocol`. An unknown cause is answered as a server error with the parent reason. */
export function apiErrorAnswer(cause: string, protocol: ApiProtocol): ApiErrorAnswer {
  const existing = EXISTING[cause]
  if (existing) {
    return { status: existing[0], envelope: 'existing', type: 'existing', code: existing[1], messageKeys: ['existing'], marksNoRetry: false }
  }
  const [status, type, code, messageKeys] = OPENAI_ROWS[cause] ?? [500, 'server_error', cause, PARENT]
  const marksNoRetry = cause === 'reload_failed'
  if (protocol === 'anthropic') return { status, envelope: 'anthropic', type: 'api_error', code: null, messageKeys, marksNoRetry }
  return { status, envelope: 'openai', type, code, messageKeys, marksNoRetry }
}

export interface OpenAiErrorBody {
  error: { message: string; type: string; param: string | null; code: string | null }
}

export interface AnthropicErrorBody {
  type: 'error'
  error: { type: string; message: string }
}

/** The body of `answer` with its filled `message`; `param` is null when the answer names no field (SF-75). */
export function errorBody(answer: ApiErrorAnswer, message: string, param?: string | null): OpenAiErrorBody | AnthropicErrorBody {
  if (answer.envelope === 'anthropic') return { type: 'error', error: { type: answer.type, message } }
  return { error: { message, type: answer.type, param: param ?? null, code: answer.code } }
}
