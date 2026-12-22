// One media API request in hand, as each endpoint answers it, and the answer of a refusal or failure, which also
// finishes the request's log entry and summary line (MGAP-C-091).
import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { ApiCaller } from '../api-caller'
import { type ApiFailure, failureAnswer } from '../api-failure'
import type { ApiLogEntry } from '../api-log'
import type { ApiSubmission } from '../domain/api-request'
import type { MediaApiEndpoint } from '../domain/api-route'
import type { MediaApi } from '../media-api'

/** One request in hand: what each endpoint answers from. */
export interface ApiCall {
  c: Context
  api: MediaApi
  caller: ApiCaller
  log: ApiLogEntry
  endpoint: MediaApiEndpoint
  videoId?: string
  accepted: ApiSubmission
  files: { field: string; bytes: Uint8Array; size?: number }[]
  body: Record<string, unknown>
}

/** Answers `failure`, finishing the request's log entry. */
export function failed(c: Context, log: ApiLogEntry, failure: ApiFailure): Response {
  const answer = failureAnswer(failure)
  log.end(answer.status, answer.body.error.code)
  return c.json(answer.body, answer.status as ContentfulStatusCode, answer.headers)
}
