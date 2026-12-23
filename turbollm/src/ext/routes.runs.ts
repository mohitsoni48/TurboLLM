// turbollm/src/ext/routes.runs.ts
//
// The generating path and the run resources (spec 27 §5.1, §6, §8). Generate's steps are in generate-steps.ts; both
// run streams are written by run-stream.ts. The gate, the generation and the terminal write happen inside the
// injected run body (generation.ts in production): these routes never touch `d.gate`.
import type { Context, Hono } from 'hono'
import type { Deps } from '../deps.js'
import { AuditLog, auditMiddleware } from './audit.js'
import { requireScope, scopeFor } from './auth.js'
import { toRunDTO } from './dto.js'
import { extError } from './errors.js'
import { type ExtRunContext, generateTurn } from './generate-steps.js'
import { IdempotencyStore } from './idempotency.js'
import { buildOpenApiDocument } from './openapi.js'
import { DEFAULT_MAX_IN_FLIGHT_PER_TENANT, DEFAULT_REQUESTS_PER_MINUTE_PER_TENANT, TenantLimiter } from './limits.js'
import type { PublicRun, PublicRunManager, RunBody } from './run-manager.js'
import { type ExtKeyWatch, writeRunStream } from './run-stream.js'

const BASE = '/api/ext/v1'

export interface RunDeps {
  /** Builds the body the manager drives. Injected so route tests need no model. */
  makeBody: (args: { chatId: string; messageId: string; scope: { tenant: string; owner: string } }) => RunBody
}

export interface ExtRouteDeps {
  idempotency: IdempotencyStore
  limiter: TenantLimiter
  audit?: AuditLog
  /** Ends a run stream once the key that opened it goes (mount.ts); without it, streams are held by holdOpen alone. */
  keys?: ExtKeyWatch
}

/** `ext` is optional so a test harness that registers these routes without mount.ts gets private, generously capped
 *  instances. auditMiddleware is registered before requireScope on every mutating route: requireScope returns without
 *  calling next() on a refusal, so an audit after it would never record that refusal. */
export function registerExtRunRoutes(app: Hono, d: Deps, runs: PublicRunManager, rd: RunDeps, ext?: ExtRouteDeps): void {
  const limiter = ext?.limiter ?? new TenantLimiter({ maxInFlight: DEFAULT_MAX_IN_FLIGHT_PER_TENANT, ratePerMinute: DEFAULT_REQUESTS_PER_MINUTE_PER_TENANT })
  const audit = ext?.audit ?? new AuditLog(d.db)
  const g: ExtRunContext = { d, runs, rd, idempotency: ext?.idempotency ?? new IdempotencyStore(), limiter, keys: ext?.keys }

  app.post(`${BASE}/chats/:id/messages/generate`, auditMiddleware(audit, 'run.start'), requireScope('runs:write'), (c) => generateTurn(c, g, c.req.header('Idempotency-Key')))

  app.get(`${BASE}/runs`, requireScope('chats:read'), (c) => {
    const scope = scopeFor(c, c.req.query('owner'))
    return c.json({ data: runs.list(scope.tenant, scope.owner).map(toRunDTO) })
  })

  app.get(`${BASE}/runs/:id`, requireScope('chats:read'), (c) => {
    const run = ownRun(c, runs, c.req.query('owner'))
    if (run instanceof Response) return run
    runs.touch(run.id) // a poll is liveness (spec §6.5): without this the reaper kills pollers
    return c.json(toRunDTO(run))
  })

  app.get(`${BASE}/runs/:id/stream`, requireScope('chats:read'), (c) => {
    const run = ownRun(c, runs, c.req.query('owner'))
    return run instanceof Response ? run : streamFrom(c, g, run, c.req.query('after'))
  })

  app.post(`${BASE}/runs/:id/cancel`, auditMiddleware(audit, 'run.cancel'), requireScope('runs:write'), (c) => {
    const run = ownRun(c, runs, c.req.query('owner'))
    if (run instanceof Response) return run
    if (!runs.cancel(run.id)) return extError(c, 'conflict', 'not_active', 'That run has already ended.')
    return c.json(toRunDTO(run))
  })

  // The document a client reads to discover the schema, last as before. It sits behind the surface-wide request-id,
  // auth and rate-limit middleware like every route here, with no requireScope (EXT_ROUTES says why).
  app.get(`${BASE}/openapi.json`, (c) => c.json(buildOpenApiDocument(d.version)))
}

/** The run `:id` names, when it is the caller's: tenant and owner both, since one tenant key serves many end users.
 *  Another tenant's, another owner's and a missing run get the same 404, so none of them leaks existence. */
function ownRun(c: Context, runs: PublicRunManager, owner: string | undefined): PublicRun | Response {
  const scope = scopeFor(c, owner)
  const run = runs.get(c.req.param('id') ?? '')
  if (!run || run.tenant !== scope.tenant || run.owner !== scope.owner) return extError(c, 'not_found', 'not_found', 'Not found.')
  return run
}

/** `after` is exclusive: the last event_seq the client has. Absent or 0 replays from the first frame. A non-integer
 *  cursor matches no frame and a cursor past the last frame names frames never sent: both are a 400, checked before
 *  the stream opens. A cursor older than the replay buffer gets 409 replay_window_exceeded. */
function streamFrom(c: Context, g: ExtRunContext, run: PublicRun, afterParam: string | undefined): Response {
  const after = afterParam ? Number(afterParam) : undefined
  if (after !== undefined && !Number.isInteger(after)) {
    return extError(c, 'invalid_request', 'invalid_input', '`after` must be an integer event_seq.', { param: 'after' })
  }
  const from = after !== undefined ? after + 1 : 0
  if (g.runs.isPastEnd(run.id, from)) {
    return extError(c, 'invalid_request', 'invalid_input', `\`after\` is past the last frame this run has sent (event_seq ${run.eventSeq}).`, { param: 'after' })
  }
  if (!g.runs.canReplayFrom(run.id, from)) {
    return extError(c, 'conflict', 'replay_window_exceeded', 'That cursor has aged out of the replay buffer. Re-read the message, then attach at the run current event_seq.')
  }
  return writeRunStream(c, g.runs, g.keys, { runId: run.id, fromSeq: from })
}
