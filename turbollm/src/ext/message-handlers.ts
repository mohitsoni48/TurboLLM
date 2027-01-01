// turbollm/src/ext/message-handlers.ts
//
// The message handlers of /api/ext/v1 (spec 27), registered by routes.chats.ts. A message's `:id` names the message,
// so the run_active check (spec §7.2) looks the message up first to learn its chat.
import type { Context } from 'hono'
import type { ChatMessage } from '../chat/store/types.js'
import { scopeFor } from './auth.js'
import { parseInclude, toMessageDTO } from './dto.js'
import { extError, storeErrorResponse } from './errors.js'
import { type CheckedMessage, contentBytesRefusal, messageContentRefusal, messageShapeRefusal, metadataBytesRefusal, ownerRefusal, pageLimit, readExtBody } from './ext-request.js'
import { type ExtChatContext, runActiveRefusal } from './chat-handlers.js'

interface CreateMessageBody extends CheckedMessage {
  role?: 'user' | 'assistant'
  reasoning?: string
  generate?: boolean
}

interface MessagePatchBody {
  content?: unknown
  metadata?: Record<string, unknown>
  owner?: unknown
  if_version?: number
}

/** The message on the wire, with what `include` asks for. */
async function messageAnswer(c: Context, { d }: ExtChatContext, msg: ChatMessage, include: string | undefined, status: 200 | 201 = 200): Promise<Response> {
  return c.json(await toMessageDTO(msg, parseInclude(include), d.db.attachments, scopeFor(c).tenant), status)
}

export async function listMessages(c: Context, h: ExtChatContext, query: { owner?: string; cursor?: string; limit?: string; include?: string }): Promise<Response> {
  const limit = pageLimit(query.limit)
  if (Number.isNaN(limit)) return extError(c, 'invalid_request', 'invalid_input', '`limit` must be an integer.', { param: 'limit' })
  try {
    const scope = scopeFor(c, query.owner)
    const page = await h.d.chatStore.listMessages(scope, c.req.param('id') ?? '', { cursor: query.cursor, limit })
    const include = parseInclude(query.include)
    const data = await Promise.all(page.data.map((m) => toMessageDTO(m, include, h.d.db.attachments, scope.tenant)))
    return c.json({ data, has_more: page.hasMore, next_cursor: page.nextCursor })
  } catch (e) {
    return storeErrorResponse(c, e)
  }
}

/** An append (`generate: false`) is stored here; the default path forwards to generate. Both message-creating routes
 *  share one set of shape guards and caps (ext-request.ts). */
export async function createMessage(c: Context, h: ExtChatContext, include: string | undefined): Promise<Response> {
  const b = await readExtBody<CreateMessageBody>(c)
  if (b instanceof Response) return b
  const refusal = messageShapeRefusal(c, b, ['user', 'assistant'], "`role` must be 'user' or 'assistant'.")
  if (refusal) return refusal
  const content = (b.content ?? '').trim()
  const tooMuch = messageContentRefusal(c, content, b.attachments, b.metadata)
  if (tooMuch) return tooMuch
  return b.generate === false ? appendMessage(c, h, b, content, include) : forwardToGenerate(c, h, b, content)
}

/** Refused while the chat's run answers, or the append would land after the reply's placeholder. */
async function appendMessage(c: Context, h: ExtChatContext, b: CreateMessageBody, content: string, include: string | undefined): Promise<Response> {
  const scope = scopeFor(c, b.owner)
  const chatId = c.req.param('id') ?? ''
  const busy = runActiveRefusal(c, h.runs, scope, chatId)
  if (busy) return busy
  try {
    const msg = await h.d.chatStore.addMessage(scope, chatId, { role: b.role ?? 'user', content, reasoning: b.reasoning, attachments: b.attachments, metadata: b.metadata })
    // The created message, not the chat the `:id` names.
    c.set('auditTargetId', msg.id)
    return await messageAnswer(c, h, msg, include, 201)
  } catch (e) {
    return storeErrorResponse(c, e)
  }
}

/** Forwards to generate (routes.runs.ts), which derives the scope again from the forwarded key. The headers carry this
 *  request's own id (so both audit rows correlate) and the internal-forward mark (so the budget is charged once).
 *  `c.env` gives the forward this request's socket, so lanAuth judges it as it judged this one (with none, a tunnel
 *  requiring an Access login refused it). `:id` arrives decoded and is encoded again, or '..%2Fchats%3F' would forward
 *  to POST /chats. Generate names the user message it created in X-Ext-User-Message-Id, for this route's audit row. */
async function forwardToGenerate(c: Context, { app, forward }: ExtChatContext, b: CreateMessageBody, content: string): Promise<Response> {
  const headers = new Headers(c.req.raw.headers)
  headers.set('X-Request-Id', c.get('requestId'))
  headers.set(forward.header, forward.token)
  const url = new URL(`/api/ext/v1/chats/${encodeURIComponent(c.req.param('id') ?? '')}/messages/generate`, c.req.url)
  const res = await app.fetch(new Request(url, { method: 'POST', headers, body: JSON.stringify({ ...b, content }) }), c.env)
  const userMessageId = res.headers.get('X-Ext-User-Message-Id')
  if (userMessageId) c.set('auditTargetId', userMessageId)
  return res
}

export async function readMessage(c: Context, h: ExtChatContext, owner: string | undefined, include: string | undefined): Promise<Response> {
  try {
    const msg = await h.d.chatStore.getMessage(scopeFor(c, owner), c.req.param('id') ?? '')
    return msg ? await messageAnswer(c, h, msg, include) : extError(c, 'not_found', 'not_found', 'Not found.')
  } catch (e) {
    return storeErrorResponse(c, e)
  }
}

/** An edit is capped like a create: otherwise a small message could be edited to any size. */
export async function updateMessage(c: Context, h: ExtChatContext, include: string | undefined): Promise<Response> {
  const b = await readExtBody<MessagePatchBody>(c)
  if (b instanceof Response) return b
  const refusal = patchRefusal(c, b)
  if (refusal) return refusal
  const scope = scopeFor(c, b.owner as string | undefined)
  const id = c.req.param('id') ?? ''
  try {
    const existing = await h.d.chatStore.getMessage(scope, id)
    if (!existing) return extError(c, 'not_found', 'not_found', 'Not found.')
    const busy = runActiveRefusal(c, h.runs, scope, existing.chatId)
    if (busy) return busy
    const msg = await h.d.chatStore.updateMessage(scope, id, { content: b.content as string | undefined, metadata: b.metadata, edited: true }, b.if_version)
    return msg ? await messageAnswer(c, h, msg, include) : extError(c, 'not_found', 'not_found', 'Not found.')
  } catch (e) {
    return storeErrorResponse(c, e)
  }
}

/** owner, content's type, then the caps. A message patch has no attachments. */
function patchRefusal(c: Context, b: MessagePatchBody): Response | null {
  const badOwner = ownerRefusal(c, b.owner)
  if (badOwner) return badOwner
  if (b.content !== undefined && typeof b.content !== 'string') return extError(c, 'invalid_request', 'invalid_input', '`content` must be a string.', { param: 'content' })
  return (b.content !== undefined ? contentBytesRefusal(c, b.content) : null) ?? metadataBytesRefusal(c, b.metadata)
}

export async function deleteMessage(c: Context, { d, runs }: ExtChatContext, owner: string | undefined): Promise<Response> {
  const scope = scopeFor(c, owner)
  const id = c.req.param('id') ?? ''
  try {
    const existing = await d.chatStore.getMessage(scope, id)
    if (!existing) return extError(c, 'not_found', 'not_found', 'Not found.')
    const busy = runActiveRefusal(c, runs, scope, existing.chatId)
    if (busy) return busy
    return (await d.chatStore.deleteMessage(scope, id)) ? c.body(null, 204) : extError(c, 'not_found', 'not_found', 'Not found.')
  } catch (e) {
    return storeErrorResponse(c, e)
  }
}
