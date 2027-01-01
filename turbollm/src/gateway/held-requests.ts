// Text requests held while media generation has the GPU (media-generation/api MGAP-C-080 to MGAP-C-082, MGAP-C-110):
// a /v1 chat completion, embeddings or messages request whose target is this machine waits, with no time limit, while
// a holder claims the GPU or the guard loads the swapped-out model back (ComfyGuard's own predicate). A streaming one
// opens its stream at once and gets the protocol's keep-alive until the request is handled as it is with nothing held;
// a client that leaves is dropped before it reaches an engine; a failed reload ends every held request with
// reload_failed naming the model. The rest of the request is the gateway's own handler, run again once the hold ends.
import { randomUUID } from 'node:crypto'
import { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { streamSSE } from 'hono/streaming'
import { holdOpen } from '../auth'
import type { Deps } from '../deps'
import type { ComfyGuard } from '../engines/comfy-guard'
import { apiErrorAnswer } from '../media/api/domain/api-errors'
import { type HeldRoute, heldRequestPlan } from '../media/api/domain/held-wire'
import { apiString } from '../media/api/api-strings'
import { messageStartEvent, pingWhilePending } from './anthropic'

export type HoldEnd = { go: true } | { left: true } | { reloadFailed: string }

/** One request that may be held: its route, the model it names, whether it streams, and how its handler runs again. */
export interface HeldRequest {
  route: HeldRoute
  model: string
  stream: boolean
  /** The gateway's keep-alive cadence (GatewayOptions.pingIntervalMs). */
  pingIntervalMs: number
  /** The gateway's handler of the request, run on `ctx` once the hold ends; it is not held again. */
  resume: (ctx: Context) => Promise<Response>
}

/** The status logged for a held request whose client left. */
const CLIENT_LEFT = 499

/** Holds `request` when it must wait, and answers it; null when it is not held (the handler goes on as today). */
export async function heldAnswer(c: Context, d: Deps, request: HeldRequest): Promise<Response | null> {
  const guard = d.comfy
  const swappedOut = !!guard && gpuWaits(guard)
  const targetIsLocal = d.modelRouter.resolveRemoteTarget(request.model) === undefined
  const plan = heldRequestPlan({ route: request.route, stream: request.stream, swappedOut, targetIsLocal })
  if (!plan.held) return null
  if (plan.opensAtOnce) return heldStream(c, d, request)
  const end = await holdForModel(d, request.model, c.req.raw.signal)
  if ('left' in end) return new Response(null, { status: CLIENT_LEFT })
  if ('reloadFailed' in end) return reloadFailedAnswer(c, request.route, end.reloadFailed)
  return request.resume(c)
}

/** Waits while a holder claims the GPU or the swapped-out model is being loaded back; reads how the hold ended for a
 *  request naming `model`. */
export async function holdForModel(d: Deps, model: string, signal: AbortSignal): Promise<HoldEnd> {
  const guard = d.comfy
  if (!guard) return { go: true }
  let awaited = swappedModel(guard)
  while (gpuWaits(guard) && !signal.aborted) {
    await nextChange(guard, signal)
    awaited = swappedModel(guard) ?? awaited
  }
  if (signal.aborted) return { left: true }
  return awaited !== null && reloadFailed(d, awaited, model) ? { reloadFailed: d.modelRouter.resolveLocal(awaited)?.name ?? awaited } : { go: true }
}

/** The reload of `awaited` failed and the request was waiting for that model: the primary is in error with the reload's
 *  load as its restart, and the request names it, names no model, or auto-swap is off. A user load that took the
 *  reload's place (MGEN-C-031.3) is not a failure of the reload, and a request for another model is routed as today. */
function reloadFailed(d: Deps, awaited: string, model: string): boolean {
  if (d.manager.status().state !== 'error' || d.manager.restartOpts()?.model.key !== awaited) return false
  return !model.trim() || !d.store.read().gateway.autoSwap || d.modelRouter.targetEntry(model)?.key === awaited
}

/** Something holds the GPU or loads the swapped-out model back: only then is a request's body read for the hold. */
function mayHold(d: Deps): boolean {
  return !!d.comfy && gpuWaits(d.comfy)
}

function gpuWaits(guard: ComfyGuard): boolean {
  return guard.isBlocked() || guard.waitsForGpu()
}

/** The model the hold took out, while it is held or being loaded back. */
function swappedModel(guard: ComfyGuard): string | null {
  return guard.modelKeyLoadedOnRelease() ?? guard.modelKeyReloading()
}

function nextChange(guard: ComfyGuard, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    const done = () => {
      off()
      signal.removeEventListener('abort', done)
      resolve()
    }
    const off = guard.onChange(done)
    signal.addEventListener('abort', done, { once: true })
  })
}

/** The reload_failed answer of a request whose stream was not opened (MGAP-C-080.4, MGAP-C-082.2, .4, .5). */
function reloadFailedAnswer(c: Context, route: HeldRoute, model: string): Response {
  const protocol = route === 'messages' ? 'anthropic' : 'openai'
  const answer = apiErrorAnswer('reload_failed', protocol)
  return c.json(reloadFailedBody(route, model), answer.status as ContentfulStatusCode, { 'x-should-retry': 'false' })
}

function reloadFailedBody(route: HeldRoute, model: string): Record<string, unknown> {
  const message = apiString('mgen.error.reload_failed', { model })
  if (route === 'messages') return { type: 'error', error: { type: 'api_error', message } }
  const answer = apiErrorAnswer('reload_failed', 'openai')
  return { error: { message, type: answer.type, code: answer.code } }
}

/** A held stream: opened at once, keep-alives while held and while the handler waits for its engine, then the
 *  handler's own stream, or its refusal as the one in-stream error that ends the stream (MGAP-C-081, MGAP-C-082). */
function heldStream(c: Context, d: Deps, request: HeldRequest): Response {
  const messages = request.route === 'messages'
  return streamSSE(
    c,
    holdOpen(c, async (stream) => {
      const keepAlive = messages
        ? () => stream.writeSSE({ event: 'ping', data: JSON.stringify({ type: 'ping' }) })
        : () => stream.write(': keep-alive\n\n').then(() => undefined)
      if (messages) await stream.writeSSE(messageStartEvent(`msg_${randomUUID().replace(/-/g, '')}`, request.model))
      else await keepAlive()
      const answer = await pingWhilePending(afterHold(c, d, request), keepAlive, request.pingIntervalMs, discard)
      if (answer === null) return
      if (answer.ok && answer.body) {
        for await (const chunk of answer.body) await stream.write(chunk as Uint8Array)
        return
      }
      const body = await refusalBody(answer)
      if (messages) await stream.writeSSE({ event: 'error', data: JSON.stringify(body) })
      else await stream.write(`data: ${JSON.stringify(body)}\n\n`)
    }),
  )
}

/** The handler's answer once the hold ends, a reload_failed refusal, or null when the client left. */
async function afterHold(c: Context, d: Deps, request: HeldRequest): Promise<Response | null> {
  const end = await holdForModel(d, request.model, c.req.raw.signal)
  if ('left' in end) return null
  if ('reloadFailed' in end) return Response.json(reloadFailedBody(request.route, end.reloadFailed), { status: 503 })
  return request.resume(freshContext(c))
}

/** A context of the same request for the handler of a held stream: the held stream's own answer is already `c`'s, so
 *  a handler setting a header on `c` would change a sent answer. The body read so far is carried over. */
function freshContext(c: Context): Context {
  const fresh = new Context(c.req.raw, { env: c.env, path: c.req.path })
  fresh.req.bodyCache = c.req.bodyCache
  return fresh
}

/** An answer nobody will read: its body is let go. */
function discard(answer: Response | null): void {
  answer?.body?.cancel().catch(() => undefined)
}

/** The error body of a refusal, as the handler answered it; a body that is not JSON is carried as its message. */
async function refusalBody(answer: Response): Promise<Record<string, unknown>> {
  const text = await answer.text()
  try {
    const parsed = JSON.parse(text) as unknown
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
  return { error: { message: text || `HTTP ${answer.status}`, type: 'server_error', code: null } }
}

/** A /v1 chat completion or embeddings request as the hold reads it; null for any other path or a body that is not a
 *  JSON object (the handler answers those as today). */
export async function v1HeldRequest(c: Context, d: Deps, pathname: string, pingIntervalMs: number, resume: HeldRequest['resume']): Promise<HeldRequest | null> {
  if (c.req.method !== 'POST' || !mayHold(d)) return null
  const route: HeldRoute | null = pathname === '/v1/chat/completions' ? 'chat_completions' : pathname === '/v1/embeddings' ? 'embeddings' : null
  const body = route ? await jsonObject(c) : null
  if (!route || !body) return null
  return { route, model: typeof body.model === 'string' ? body.model : '', stream: body.stream === true, pingIntervalMs, resume }
}

/** A POST /v1/messages request as the hold reads it. */
export async function messagesHeldRequest(c: Context, d: Deps, pingIntervalMs: number, resume: HeldRequest['resume']): Promise<HeldRequest | null> {
  const body = mayHold(d) ? await jsonObject(c) : null
  if (!body) return null
  return { route: 'messages', model: typeof body.model === 'string' ? body.model : '', stream: body.stream === true, pingIntervalMs, resume }
}

/** The request's JSON body when it is an object. The body is read through Hono's cache, so the handler reads it again. */
async function jsonObject(c: Context): Promise<Record<string, unknown> | null> {
  try {
    const body = JSON.parse(await c.req.text()) as unknown
    return body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}
