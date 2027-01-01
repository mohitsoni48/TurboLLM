// turbollm/src/ext/routes.chats.ts
//
// /api/ext/v1 (spec 27): the surface-wide middleware, then the chat, message, capabilities and audit routes. The
// handlers are in chat-handlers.ts and message-handlers.ts; each registration reads its query parameters and headers
// itself, so what a route reads stays next to its path (ext/openapi.test.ts checks them against the document).
import { randomUUID } from 'node:crypto'
import type { Context, Hono } from 'hono'
import { requestId as requestIdMiddleware } from 'hono/request-id'
import type { Deps } from '../deps.js'
import { AuditLog, auditMiddleware, recordRateLimitRefusal, toAuditDTO } from './audit.js'
import { extAuth, requireScope, scopeFor } from './auth.js'
import { createChat, deleteChat, type ExtChatContext, readChat, updateChat } from './chat-handlers.js'
import { toChatDTO } from './dto.js'
import { extError, requestId as makeRequestId, storeErrorResponse } from './errors.js'
import { IdempotencyStore } from './idempotency.js'
import { DEFAULT_MAX_IN_FLIGHT_PER_TENANT, DEFAULT_REQUESTS_PER_MINUTE_PER_TENANT, MAX_ATTACHMENTS, MAX_BODY_BYTES, TenantLimiter } from './limits.js'
import { pageLimit } from './ext-request.js'
import { createMessage, deleteMessage, listMessages, readMessage, updateMessage } from './message-handlers.js'
import type { PublicRunManager } from './run-manager.js'

const BASE = '/api/ext/v1'

export interface ExtRouteDeps {
  idempotency: IdempotencyStore
  limiter: TenantLimiter
  audit?: AuditLog
}

/** ISO 8601 extended format: `YYYY`, `YYYY-MM` or `YYYY-MM-DD`, and after a full date optionally
 *  `THH:mm[:ss[.fraction]]` with `Z` or `±HH:mm`; `t` and `z` may be lowercase (RFC 3339). The offset's sign may be a
 *  space (group 4): a query string decodes a raw `+` to a space, so the documented `since=...T12:00:00+02:00` typed
 *  into a URL arrives as `...T12:00:00 02:00`. */
const ISO_8601 = /^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|([+ -])\d{2}:\d{2})?)?)?)?$/i

/** GET /audit's `since` as epoch ms, or NaN when it is not in that format: a bare Date.parse also takes V8's legacy
 *  forms (`since=1` read as 2001). Date.parse rolls an impossible day over ('2026-02-30' is 2 March), so the day is
 *  checked too; setUTCFullYear, unlike Date.UTC, keeps years 0-99. */
function parseIsoInstant(v: string): number {
  const m = ISO_8601.exec(v)
  if (!m) return NaN
  if (m[3] !== undefined) {
    const d = new Date(0)
    d.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
    if (d.getUTCDate() !== Number(m[3])) return NaN
  }
  return Date.parse((m[4] === ' ' ? v.replace(' ', '+') : v).toUpperCase())
}

/** `ext` and `runs` are optional so a harness that registers these routes without mount.ts gets private, generously
 *  capped instances (and no run_active refusal). */
export function registerExtChatRoutes(app: Hono, d: Deps, ext?: ExtRouteDeps, runs?: PublicRunManager): void {
  const h: ExtChatContext = {
    app,
    d,
    runs,
    idempotency: ext?.idempotency ?? new IdempotencyStore(),
    limiter: ext?.limiter ?? new TenantLimiter({ maxInFlight: DEFAULT_MAX_IN_FLIGHT_PER_TENANT, ratePerMinute: DEFAULT_REQUESTS_PER_MINUTE_PER_TENANT }),
    audit: ext?.audit ?? new AuditLog(d.db),
    forward: { header: 'X-Ext-Internal-Forward', token: randomUUID() },
  }
  registerSurfaceMiddleware(app, h)
  registerChatResourceRoutes(app, h)
  registerMessageResourceRoutes(app, h)
  registerAuditRoute(app, h)
}

/** Request id first (an inbound X-Request-Id is honoured, else a `req_<uuid>`, so one id ties an error answer to its
 *  audit row), then extAuth, then the tenant's request budget over the whole surface, the run routes included (spec
 *  27 §8.4). A refusal there is audited by the limiter itself: it runs ahead of every route's auditMiddleware. The
 *  internal forward to generate is not charged again. */
function registerSurfaceMiddleware(app: Hono, h: ExtChatContext): void {
  app.use(`${BASE}/*`, requestIdMiddleware({ generator: () => makeRequestId() }))
  app.use(`${BASE}/*`, extAuth(h.d))
  app.use(`${BASE}/*`, async (c, next) => {
    const isInternalForward = c.req.header(h.forward.header) === h.forward.token
    if (!isInternalForward && !h.limiter.tryRequest(c.get('extTenant'))) {
      await recordRateLimitRefusal(h.audit, c, 429)
      return extError(c, 'capacity', 'rate_limited', 'Too many requests for this tenant. Slow down and retry shortly.', { status: 429, retryable: true, retryAfterMs: 60_000 })
    }
    await next()
  })
}

/** auditMiddleware comes before requireScope on every mutating route: requireScope returns without next() on a
 *  refusal, so an audit after it would never record that 403. */
function registerChatResourceRoutes(app: Hono, h: ExtChatContext): void {
  const { audit } = h
  app.get(`${BASE}/capabilities`, (c) => c.json({
    capabilities: h.d.chatStore.capabilities,
    limits: { max_page_size: 200, max_body_bytes: MAX_BODY_BYTES, max_attachments: MAX_ATTACHMENTS },
  }))
  app.get(`${BASE}/chats`, requireScope('chats:read'), (c) => listChats(c, h, { owner: c.req.query('owner'), cursor: c.req.query('cursor'), limit: c.req.query('limit'), q: c.req.query('q') }))
  app.post(`${BASE}/chats`, auditMiddleware(audit, 'chat.create'), requireScope('chats:write'), (c) => createChat(c, h, c.req.header('Idempotency-Key')))
  app.get(`${BASE}/chats/:id`, requireScope('chats:read'), (c) => readChat(c, h, c.req.query('owner')))
  app.patch(`${BASE}/chats/:id`, auditMiddleware(audit, 'chat.update'), requireScope('chats:write'), (c) => updateChat(c, h))
  app.delete(`${BASE}/chats/:id`, auditMiddleware(audit, 'chat.delete'), requireScope('chats:write'), (c) => deleteChat(c, h, c.req.query('owner')))
}

function registerMessageResourceRoutes(app: Hono, h: ExtChatContext): void {
  const { audit } = h
  app.get(`${BASE}/chats/:id/messages`, requireScope('chats:read'), (c) => listMessages(c, h, { owner: c.req.query('owner'), cursor: c.req.query('cursor'), limit: c.req.query('limit'), include: c.req.query('include') }))
  app.post(`${BASE}/chats/:id/messages`, auditMiddleware(audit, 'message.create'), requireScope('chats:write'), (c) => createMessage(c, h, c.req.query('include')))
  app.get(`${BASE}/messages/:id`, requireScope('chats:read'), (c) => readMessage(c, h, c.req.query('owner'), c.req.query('include')))
  app.patch(`${BASE}/messages/:id`, auditMiddleware(audit, 'message.update'), requireScope('chats:write'), (c) => updateMessage(c, h, c.req.query('include')))
  app.delete(`${BASE}/messages/:id`, auditMiddleware(audit, 'message.delete'), requireScope('chats:write'), (c) => deleteMessage(c, h, c.req.query('owner')))
}

/** The tenant's own audit trail (spec 27 §10): read-only, never audited itself, and owner-scoped like every other read
 *  (tenant-only once leaked every owner's identity and ids). */
function registerAuditRoute(app: Hono, h: ExtChatContext): void {
  app.get(`${BASE}/audit`, requireScope('chats:read'), (c) => listAudit(c, h, { owner: c.req.query('owner'), limit: c.req.query('limit'), since: c.req.query('since'), before: c.req.query('before') }))
}

async function listChats(c: Context, { d }: ExtChatContext, query: { owner?: string; cursor?: string; limit?: string; q?: string }): Promise<Response> {
  const limit = pageLimit(query.limit)
  if (Number.isNaN(limit)) return extError(c, 'invalid_request', 'invalid_input', '`limit` must be an integer.', { param: 'limit' })
  try {
    const page = await d.chatStore.listChats(scopeFor(c, query.owner), { cursor: query.cursor, limit, q: query.q })
    return c.json({ data: page.data.map(toChatDTO), has_more: page.hasMore, next_cursor: page.nextCursor })
  } catch (e) {
    return storeErrorResponse(c, e)
  }
}

/** `limit` and `since` are checked before they reach the query. Rows store `at` as toISOString() and are compared as
 *  text, so `since` is normalised to that form or it would cut at the wrong instant. */
function listAudit(c: Context, { audit }: ExtChatContext, query: { owner?: string; limit?: string; since?: string; before?: string }): Response {
  const scope = scopeFor(c, query.owner)
  const limit = query.limit !== undefined ? Number(query.limit) : undefined
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    return extError(c, 'invalid_request', 'invalid_input', '`limit` must be a positive integer.', { param: 'limit' })
  }
  const sinceMs = query.since ? parseIsoInstant(query.since) : undefined
  if (Number.isNaN(sinceMs)) return extError(c, 'invalid_request', 'invalid_input', '`since` must be an ISO 8601 timestamp.', { param: 'since' })
  const since = sinceMs !== undefined ? new Date(sinceMs).toISOString() : undefined
  try {
    return c.json({ data: audit.list(scope.tenant, scope.owner, { limit, since, before: query.before || undefined }).map(toAuditDTO) })
  } catch (e) {
    return storeErrorResponse(c, e)
  }
}
