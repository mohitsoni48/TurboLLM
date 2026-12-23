// turbollm/src/ext/chat-handlers.ts
//
// The chat handlers of /api/ext/v1 (spec 27), registered by routes.chats.ts. Every handler takes its Scope from
// `scopeFor`: the tenant from the key alone, never the request. Not found is 404, never 403, so one tenant cannot
// probe whether another's id exists (spec 27 §7.2).
import type { Context, Hono } from 'hono'
import type { Scope } from '../chat/store/types.js'
import type { Deps } from '../deps.js'
import type { AuditLog } from './audit.js'
import { scopeFor } from './auth.js'
import { toChatDTO } from './dto.js'
import { extError, storeErrorResponse } from './errors.js'
import { ownerRefusal, readExtBody } from './ext-request.js'
import { type IdempotencyStore, requestFingerprint } from './idempotency.js'
import type { TenantLimiter } from './limits.js'
import type { PublicRunManager } from './run-manager.js'

/** The idempotency store is shared with generate's 'runs:generate': this tag keeps one reused key from colliding
 *  across the two operations. */
const IDEMPOTENCY_OP = 'chats:create'

/** What the chat and message handlers work with, built once per registration. */
export interface ExtChatContext {
  app: Hono
  d: Deps
  /** Optional for harnesses that register the chat routes alone: no run manager, no run_active refusal. */
  runs?: PublicRunManager
  idempotency: IdempotencyStore
  limiter: TenantLimiter
  audit: AuditLog
  /** Marks the internal forward POST /chats/:id/messages makes to generate, so the rate limiter does not charge one
   *  client call twice. Made per registration and never sent out, so a caller cannot forge it; the forward always
   *  overwrites a client's own value. */
  forward: { header: string; token: string }
}

interface ChatFields {
  title?: string
  model?: string
  system_prompt?: string
  sampling?: Record<string, unknown>
  metadata?: Record<string, unknown>
  owner?: unknown
}

/** Spec §7.2: a chat with a generation in flight refuses mutation with 409 run_active rather than race the run's
 *  terminal write. `isChatActive` is the run manager's own answer, true from generate's synchronous reservation on,
 *  the same check generate's admission makes, so the two never disagree. */
export function runActiveRefusal(c: Context, runs: PublicRunManager | undefined, scope: Scope, chatId: string): Response | null {
  if (!runs?.isChatActive(scope, chatId)) return null
  return extError(c, 'conflict', 'run_active', 'A generation is currently running for this chat.', { retryable: true })
}

/** A remembered Idempotency-Key (spec §7.6) answers the chat its first use created, checked before any store write;
 *  the owner is part of the key. The entry is remembered once the chat exists. */
export async function createChat(c: Context, { d, idempotency }: ExtChatContext, idempotencyKey: string | undefined): Promise<Response> {
  const b = await readExtBody<ChatFields>(c)
  if (b instanceof Response) return b
  const badOwner = ownerRefusal(c, b.owner)
  if (badOwner) return badOwner
  const scope = scopeFor(c, b.owner as string | undefined)
  const key = idempotencyKey?.trim() || undefined
  const fingerprint = key ? requestFingerprint([b.title, b.model, b.system_prompt, b.sampling, b.metadata]) : ''
  const cached = key ? (idempotency.lookup(scope.tenant, scope.owner, IDEMPOTENCY_OP, key) as { dto: { id?: string }; fingerprint: string } | null) : null
  if (cached) return replayCreatedChat(c, cached, fingerprint)
  try {
    const chat = await d.chatStore.createChat(scope, { title: b.title, model: b.model, systemPrompt: b.system_prompt, sampling: b.sampling, metadata: b.metadata })
    c.set('auditTargetId', chat.id)
    const dto = toChatDTO(chat)
    if (key) idempotency.remember(scope.tenant, scope.owner, IDEMPOTENCY_OP, key, { dto, fingerprint })
    return c.json(dto, 201)
  } catch (e) {
    return storeErrorResponse(c, e)
  }
}

/** The same key with another body is another request, never a replay. POST /chats has no `:id`, so the audit row
 *  takes the cached chat's id. */
function replayCreatedChat(c: Context, cached: { dto: { id?: string }; fingerprint: string }, fingerprint: string): Response {
  if (cached.fingerprint !== fingerprint) {
    return extError(c, 'conflict', 'idempotency_key_reused', 'This Idempotency-Key was already used for a different request. Use a new Idempotency-Key for a new chat.', { status: 409, retryable: false })
  }
  if (cached.dto.id) c.set('auditTargetId', cached.dto.id)
  return c.json(cached.dto, 201)
}

export async function readChat(c: Context, { d }: ExtChatContext, owner: string | undefined): Promise<Response> {
  try {
    const chat = await d.chatStore.getChat(scopeFor(c, owner), c.req.param('id') ?? '')
    return chat ? c.json(toChatDTO(chat)) : extError(c, 'not_found', 'not_found', 'Not found.')
  } catch (e) {
    return storeErrorResponse(c, e)
  }
}

export async function updateChat(c: Context, { d, runs }: ExtChatContext): Promise<Response> {
  const b = await readExtBody<ChatFields & { if_version?: number }>(c)
  if (b instanceof Response) return b
  const badOwner = ownerRefusal(c, b.owner)
  if (badOwner) return badOwner
  const scope = scopeFor(c, b.owner as string | undefined)
  const chatId = c.req.param('id') ?? ''
  const busy = runActiveRefusal(c, runs, scope, chatId)
  if (busy) return busy
  try {
    const chat = await d.chatStore.updateChat(scope, chatId, { title: b.title, systemPrompt: b.system_prompt, sampling: b.sampling, metadata: b.metadata }, b.if_version)
    return chat ? c.json(toChatDTO(chat)) : extError(c, 'not_found', 'not_found', 'Not found.')
  } catch (e) {
    return storeErrorResponse(c, e)
  }
}

export async function deleteChat(c: Context, { d, runs }: ExtChatContext, owner: string | undefined): Promise<Response> {
  const scope = scopeFor(c, owner)
  const chatId = c.req.param('id') ?? ''
  const busy = runActiveRefusal(c, runs, scope, chatId)
  if (busy) return busy
  try {
    return (await d.chatStore.deleteChat(scope, chatId)) ? c.body(null, 204) : extError(c, 'not_found', 'not_found', 'Not found.')
  } catch (e) {
    return storeErrorResponse(c, e)
  }
}
