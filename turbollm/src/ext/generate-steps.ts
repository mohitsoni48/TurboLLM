// turbollm/src/ext/generate-steps.ts
//
// POST /chats/:id/messages/generate (spec 27 §5.1, §6, §8) as named steps, in the order the route has always run
// them (RTMD-C-105): read and shape-guard the body, scope, idempotent replay, validation, chat reservation and
// lookup, hold wait and model refusal, context fit, limiter charge, persist, start the run, respond. Everything that
// can refuse runs before anything is stored, so a refusal costs no GPU time and leaves nothing behind; the chat stays
// reserved from before the first await until the run settles or the request is refused.
import type { Context } from 'hono'
import { reloadFailedRefusal, waitOutChatHold } from '../chat/held-chat-model.js'
import type { Chat, Scope } from '../chat/store/types.js'
import type { Deps } from '../deps.js'
import { scopeFor } from './auth.js'
import { checkContextFits } from './context-limit.js'
import { toRunDTO } from './dto.js'
import { extError, storeErrorResponse } from './errors.js'
import { type CheckedMessage, messageContentRefusal, messageShapeRefusal, readExtBody } from './ext-request.js'
import { buildGenerationCtx, loadFullHistory } from './generation.js'
import { type IdempotencyStore, requestFingerprint } from './idempotency.js'
import type { TenantLimiter } from './limits.js'
import type { RunDeps } from './routes.runs.js'
import type { PublicRun, PublicRunManager } from './run-manager.js'
import { type ExtKeyWatch, writeRunStream } from './run-stream.js'

/** The idempotency store is shared with routes.chats.ts's 'chats:create': this tag keeps one reused key from
 *  colliding across the two operations. */
const IDEMPOTENCY_OP = 'runs:generate'

const USER_ROLE_ONLY = "`role` must be 'user' for a turn that starts a run. Append an assistant turn with POST /chats/{id}/messages and generate: false."

/** What the generate route works with, built once per registration. */
export interface ExtRunContext {
  d: Deps
  runs: PublicRunManager
  rd: RunDeps
  idempotency: IdempotencyStore
  limiter: TenantLimiter
  keys?: ExtKeyWatch
}

/** The request, as it would be persisted. */
interface GenerateRequest {
  chatId: string
  content: string
  attachments?: string[]
  metadata?: Record<string, unknown>
  idempotencyKey?: string
  /** requestFingerprint of the chat and the message: a key reused for another request is refused, not replayed. */
  fingerprint: string
}

/** What the idempotency store remembers: enough to reattach to the run already created, not a frozen answer (its
 *  reply may still be streaming). */
interface GenerateReplay {
  runId: string
  userMessageId: string
  messageId: string
  fingerprint: string
}

interface StoredTurn {
  userMessageId: string
  assistantMessageId: string
}

export async function generateTurn(c: Context, g: ExtRunContext, idempotencyKey: string | undefined): Promise<Response> {
  const body = await readGenerateBody(c)
  if (body instanceof Response) return body
  const scope = scopeFor(c, body.owner)
  const request = generateRequest(c.req.param('id') ?? '', body, idempotencyKey)
  const replayed = replayIdempotentRun(c, g, scope, request)
  if (replayed) return replayed
  const invalid = validateGenerateRequest(c, request)
  if (invalid) return invalid
  if (!reserveChat(g, scope, request.chatId)) return extError(c, 'conflict', 'generation_in_flight', 'A generation is already running for this chat.', { retryable: true })
  const release = () => { g.runs.releaseChat(scope, request.chatId) }
  const chat = await lookupChat(c, g.d, scope, request.chatId)
  if (chat instanceof Response) return released(release, chat)
  const noModel = await modelRefusal(c, g.d)
  if (noModel) return released(release, noModel)
  const overflow = await contextOverflow(c, g.d, scope, chat, request.content)
  if (overflow) return released(release, overflow)
  if (!chargeLimiter(g.limiter, scope.tenant)) return released(release, rateLimited(c))
  const turn = await persistTurn(c, g, scope, request)
  if (turn instanceof Response) return released(() => { g.limiter.release(scope.tenant); release() }, turn)
  const run = startRun(c, g, scope, request, turn)
  return respondWithRun(c, g, run, turn)
}

/** The body with its shape guards passed. Only a user turn starts a run: the turn is stored as 'user' whatever `role`
 *  says, so an assistant turn is appended with generate: false instead. */
async function readGenerateBody(c: Context): Promise<CheckedMessage | Response> {
  const b = await readExtBody<CheckedMessage & { role?: unknown }>(c)
  if (b instanceof Response) return b
  return messageShapeRefusal(c, b, ['user'], USER_ROLE_ONLY) ?? b
}

/** `role` is not in the fingerprint: anything but 'user' was refused, so the route always stores a user turn. */
function generateRequest(chatId: string, b: CheckedMessage, idempotencyKey: string | undefined): GenerateRequest {
  const content = (b.content ?? '').trim()
  const key = idempotencyKey?.trim() || undefined
  const fingerprint = key ? requestFingerprint([chatId, content, b.attachments ?? null, b.metadata ?? null]) : ''
  return { chatId, content, attachments: b.attachments, metadata: b.metadata, idempotencyKey: key, fingerprint }
}

/** Idempotent replay (spec §7.6), before any validation, persistence or charge: a remembered key reattaches to its
 *  run. The owner is part of the key, since one tenant key serves many end users, and the run's owner is checked too.
 *  A run pruned before its entry expired is refused rather than started again (the double send this prevents). */
function replayIdempotentRun(c: Context, g: ExtRunContext, scope: Scope, request: GenerateRequest): Response | null {
  if (!request.idempotencyKey) return null
  const cached = g.idempotency.lookup(scope.tenant, scope.owner, IDEMPOTENCY_OP, request.idempotencyKey) as GenerateReplay | null
  if (!cached) return null
  const existing = g.runs.get(cached.runId)
  if (!existing || existing.tenant !== scope.tenant || existing.owner !== scope.owner) {
    return extError(c, 'conflict', 'idempotency_replay_expired', 'The original run for this Idempotency-Key is no longer available to replay. If you intend to send a new message, retry with a new Idempotency-Key.', { status: 409, retryable: false })
  }
  if (cached.fingerprint !== request.fingerprint) {
    return extError(c, 'conflict', 'idempotency_key_reused', 'This Idempotency-Key was already used for a different request (another chat or different message content). Use a new Idempotency-Key for a new message.', { status: 409, retryable: false })
  }
  c.set('auditTargetId', existing.id)
  return respondWithRun(c, g, existing, { userMessageId: cached.userMessageId, assistantMessageId: cached.messageId })
}

function validateGenerateRequest(c: Context, request: GenerateRequest): Response | null {
  return messageContentRefusal(c, request.content, request.attachments, request.metadata)
}

/** Reserved synchronously, before any await, so two near-simultaneous generates cannot both find the slot free. The
 *  run manager owns it, so routes.chats.ts's run_active check sees the chat as busy from here on. */
function reserveChat(g: ExtRunContext, scope: Scope, chatId: string): boolean {
  return g.runs.reserveChat(scope, chatId)
}

function released(release: () => void, refusal: Response): Response {
  release()
  return refusal
}

async function lookupChat(c: Context, d: Deps, scope: Scope, chatId: string): Promise<Chat | Response> {
  try {
    return (await d.chatStore.getChat(scope, chatId)) ?? extError(c, 'not_found', 'not_found', 'Not found.')
  } catch (e) {
    return storeErrorResponse(c, e)
  }
}

/** The refusal of a generate with no local model to run on, or null. Held, not refused, while the model is out for
 *  media generation (MGEN-C-031); the chat stays reserved meanwhile. When it did not come back, the request ends as a
 *  held chat turn does (MGEN-C-033). */
async function modelRefusal(c: Context, d: Deps): Promise<Response | null> {
  const hold = await waitOutChatHold(d, c.req.raw.signal)
  const ms = d.manager.status()
  if (ms.state === 'running' && ms.model) return null
  if (!hold) return extError(c, 'conflict', 'model_not_loaded', 'Load a model first.', { retryable: true })
  const refusal = reloadFailedRefusal(hold)
  return extError(c, 'engine', refusal.code, refusal.message, { status: refusal.status, retryable: true })
}

/** Context-window check (spec 27 §7.2): an over-long history is refused, never silently cut, measured on the same
 *  assembly the generation hands the engine (the whole history, paged until exhausted, with the system prompt). */
async function contextOverflow(c: Context, d: Deps, scope: Scope, chat: Chat, content: string): Promise<Response | null> {
  let history: Awaited<ReturnType<typeof loadFullHistory>>
  try {
    history = await loadFullHistory(d.chatStore, scope, chat.id)
  } catch (e) {
    return storeErrorResponse(c, e)
  }
  const engineMessages = buildGenerationCtx(chat, history).engineMessages.map((m) => ({ role: m.role, content: String(m.content ?? '') }))
  const fit = checkContextFits(d, [...engineMessages, { role: 'user', content }])
  if (fit.fits) return null
  return extError(c, 'engine', 'context_overflow', `This conversation is about ${fit.estimated} tokens, which exceeds the loaded model's ${fit.limit}-token window. Start a new chat or load a longer-context model.`, { status: 409 })
}

/** The tenant's concurrency cap (spec 27 §8.4), charged last before anything is stored. */
function chargeLimiter(limiter: TenantLimiter, tenant: string): boolean {
  return limiter.tryAcquire(tenant)
}

function rateLimited(c: Context): Response {
  return extError(c, 'capacity', 'rate_limited', 'Too many concurrent generations for this tenant. Wait for one to finish and retry.', { status: 429, retryable: true, retryAfterMs: 5_000 })
}

/** The user turn and an empty assistant placeholder, stored before the engine is touched (§7.4). */
async function persistTurn(c: Context, { d }: ExtRunContext, scope: Scope, request: GenerateRequest): Promise<StoredTurn | Response> {
  try {
    const user = await d.chatStore.addMessage(scope, request.chatId, { role: 'user', content: request.content, attachments: request.attachments, metadata: request.metadata })
    const placeholder = await d.chatStore.addMessage(scope, request.chatId, { role: 'assistant', content: '', status: 'streaming' })
    return { userMessageId: user.id, assistantMessageId: placeholder.id }
  } catch (e) {
    return storeErrorResponse(c, e)
  }
}

/** The idempotency entry is remembered as soon as the run exists, before its body's first engine call: a retry from
 *  here on reattaches. The chat reservation and the tenant's slot are released when the run settles. */
function startRun(c: Context, g: ExtRunContext, scope: Scope, request: GenerateRequest, turn: StoredTurn): PublicRun {
  const messageId = turn.assistantMessageId
  const run = g.runs.start({ scope, chatId: request.chatId, messageId, body: g.rd.makeBody({ chatId: request.chatId, messageId, scope }) })
  c.set('auditTargetId', run.id)
  if (request.idempotencyKey) {
    g.idempotency.remember(scope.tenant, scope.owner, IDEMPOTENCY_OP, request.idempotencyKey, { runId: run.id, userMessageId: turn.userMessageId, messageId, fingerprint: request.fingerprint } satisfies GenerateReplay)
  }
  void g.runs.settled(run.id).finally(() => {
    g.runs.releaseChat(scope, request.chatId)
    g.limiter.release(scope.tenant)
  })
  return run
}

/** The event stream (an event-stream Accept) or the 202 run record. A replay that has aged out of the buffer gets the
 *  reconnect route's 409 replay_window_exceeded. `X-Ext-User-Message-Id` names the user message the call created: the
 *  forward from POST /chats/:id/messages reads it for its own audit row (routes.chats.ts). */
function respondWithRun(c: Context, g: ExtRunContext, run: PublicRun, turn: StoredTurn): Response {
  c.header('X-Ext-User-Message-Id', turn.userMessageId)
  if (!(c.req.header('Accept') ?? '').includes('text/event-stream')) return c.json(toRunDTO(run), 202)
  if (!g.runs.canReplayFrom(run.id, 0)) {
    return extError(c, 'conflict', 'replay_window_exceeded', 'That cursor has aged out of the replay buffer. Re-read the message, then attach at the run current event_seq.')
  }
  const head = { run_id: run.id, user_message_id: turn.userMessageId, message_id: turn.assistantMessageId, event_seq: 0 as const }
  return writeRunStream(c, g.runs, g.keys, { runId: run.id, fromSeq: 0, head })
}
