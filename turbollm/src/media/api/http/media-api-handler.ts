// The media API's /v1 dispatcher (MGAP-C-001, MGAP-C-002, MGAP-C-090, MGAP-C-091): the gateway hands it every request
// under /v1/images and /v1/videos before any engine is chosen. A path the API does not serve answers 404 or 405 here,
// never at the engine; a request is read and checked, then answered by its endpoint, and leaves one summary line.
import type { Context } from 'hono'
import type { Deps } from '../../../deps'
import { requestLogConfig } from '../../../observability/request-log'
import { NOT_A_JSON_OBJECT } from '../../../gateway/jev-serving'
import type { MediaApi } from '../media-api'
import { type ApiCaller, mediaApiCaller } from '../api-caller'
import { type ApiFailure, apiFailure } from '../api-failure'
import { ApiLogEntry, reducedRequest } from '../api-log'
import { expectedBodyType, mediaApiSubmission } from '../domain/api-request'
import type { MediaApiEndpoint, MediaApiRoute } from '../domain/api-route'
import { IDEMPOTENCY_KEY_MAX_CHARS } from '../domain/idempotency-key'
import { apiString } from '../api-strings'
import { type ApiCall, failed } from './api-call'
import { answerImage } from './image-endpoints'
import { readApiBody } from './read-api-request'
import { answerVideo } from './video-endpoints'

export async function handleMediaApi(c: Context, d: Deps, route: NonNullable<MediaApiRoute>): Promise<Response> {
  const path = new URL(c.req.url).pathname
  const caller = mediaApiCaller(c, d)
  const log = new ApiLogEntry(
    { requestLog: () => d.requestLog, config: () => requestLogConfig(d), now: () => performance.now(), write: (line) => console.info(line) },
    { method: c.req.method, path, caller: caller.kind },
  )
  if ('refusal' in route) {
    const values = { path, method: c.req.method, id: path.split('/')[3] ?? '' }
    return failed(c, log, apiFailure(route.refusal, values))
  }
  // No media module: nothing can serve the request here (plan: not_configured). A forwarding device answers 404 (SF-68).
  const api = d.media?.api
  if (!api) return failed(c, log, apiFailure('not_configured'))
  if (api.media.forwarding) return failed(c, log, noEndpoint(c.req.method, path))
  return dispatch(c, api, caller, log, route)
}

async function dispatch(c: Context, api: MediaApi, caller: ApiCaller, log: ApiLogEntry, route: { endpoint: MediaApiEndpoint; videoId?: string }): Promise<Response> {
  const read = await readApiBody(c.req.raw)
  if ('notAnObject' in read) {
    log.end(400, 'invalid_type')
    return c.json({ error: { message: NOT_A_JSON_OBJECT, type: 'invalid_request_error', code: 'invalid_type' } }, 400)
  }
  const query = Object.fromEntries(new URL(c.req.url).searchParams)
  const idempotencyKey = c.req.header('idempotency-key')
  const body = read.body as Record<string, unknown>
  log.request(reducedRequest(body, read.files.map((f) => ({ field: f.field, size: f.size ?? f.bytes.length }))))
  const accepted = mediaApiSubmission({ endpoint: route.endpoint, ...read, query, idempotencyKey }, api.installed)
  if (!accepted.ok) return failed(c, log, refusalOf(route.endpoint, accepted))
  const call: ApiCall = { c, api, caller, log, endpoint: route.endpoint, videoId: route.videoId, accepted, files: read.files, body }
  return route.endpoint.startsWith('images.') ? answerImage(call) : answerVideo(call)
}

function refusalOf(endpoint: MediaApiEndpoint, refusal: { cause: string; param?: string; rules?: { field: string; rule: string }[] }): ApiFailure {
  const values = { expected: expectedBodyType(endpoint), max: IDEMPOTENCY_KEY_MAX_CHARS, param: refusal.param ?? '' }
  return apiFailure(refusal.cause, values, { param: refusal.param ?? null, fields: refusal.rules })
}

/** A daemon that cannot serve the media API here (no media module, or a forwarding device: SF-68). */
function noEndpoint(method: string, path: string): ApiFailure {
  return { cause: 'not_found', message: apiString('mgap.error.no_endpoint', { method, path }), param: null }
}
