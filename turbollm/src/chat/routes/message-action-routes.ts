// The message actions group (B2): edit and delete a message, its versions and switching between them (chat branching,
// GitHub #52), the legacy Regenerate set-aside, and fork.
import type { Context, Hono } from 'hono'
import type { Deps } from '../../deps'
import { nonStringField } from '../../util/string-fields'
import type { Message } from '../db'
import { forkRefused } from '../media/chat-media-hooks'
import { branchEditedQuestion, chatError, conversationNotFound, forClient, inflightRefusal, messageNotFound, readChatBody, STALE_MESSAGE } from './chat-route-support'

const STOP_FIRST = 'Stop generation first.'

export function registerMessageActionRoutes(app: Hono, d: Deps): void {
  const { db } = d
  app.put('/api/v1/conversations/:id/messages/:msgId', (c) => editMessage(c, d))

  app.delete('/api/v1/conversations/:id/messages/:msgId', (c) => {
    const { id: convId, msgId } = c.req.param()
    const msg = db.getMessage(msgId)
    if (!msg || msg.convId !== convId) return messageNotFound(c)
    db.deleteMessage(msgId)
    return c.json({ ok: true })
  })

  // Every version (active and inactive) of a message, for the ‹ 1/2 › switcher.
  app.get('/api/v1/conversations/:id/messages/:msgId/variants', (c) => {
    const { id: convId, msgId } = c.req.param()
    const msg = db.getMessage(msgId)
    if (!msg || msg.convId !== convId) return messageNotFound(c)
    if (!msg.variantGroup) return c.json({ variants: forClient([msg]) })
    return c.json({ variants: forClient(db.getMessageVariants(msg.variantGroup)) })
  })

  app.post('/api/v1/conversations/:id/messages/:msgId/activate', (c) => activateVersion(c, d))

  // The legacy Regenerate: deactivates rather than deletes the last reply, kept as a version; /continue (called next)
  // adds the new reply to its group. The web UI sends /continue { regenerate: true } instead, which deactivates only
  // once the turn can run.
  app.post('/api/v1/conversations/:id/regenerate', (c) => {
    const convId = c.req.param('id')
    const busy = inflightRefusal(c, d, convId, STOP_FIRST)
    if (busy) return busy
    const last = db.getLastMessage(convId)
    if (last?.role === 'assistant') db.deactivateMessage(last.id)
    return c.json({ ok: true })
  })

  app.post('/api/v1/conversations/:id/fork', (c) => forkConversation(c, d, c.req.param('id')))
}

/** An assistant reply is fixed in place and tagged edited. A question branches instead of destroying the history
 *  after it: the old version and everything after it is frozen, not deleted. Unchanged text branches too: the client
 *  follows every question edit with /continue, and an early return let that answer the same turn twice. Only a
 *  question on the shown branch: one a stale tab still shows would freeze this branch's newer version under it. */
async function editMessage(c: Context, d: Deps): Promise<Response> {
  const { id: convId, msgId } = c.req.param()
  const b = await readChatBody<{ content?: string }>(c)
  if (b instanceof Response) return b
  if (nonStringField(b, ['content'])) return chatError(c, 400, 'invalid_input', 'content must be a string.')
  const trimmed = b.content?.trim()
  if (!trimmed) return chatError(c, 400, 'invalid_input', 'content required.')
  const msg = d.db.getMessage(msgId)
  if (!msg || msg.convId !== convId) return messageNotFound(c)
  const busy = inflightRefusal(c, d, convId, STOP_FIRST)
  if (busy) return busy
  if (msg.role === 'assistant') {
    d.db.updateMessage(msgId, { content: trimmed, edited: true })
  } else {
    if (!msg.isActive) return chatError(c, 409, 'stale_message', STALE_MESSAGE)
    branchEditedQuestion(d.db, convId, msg, trimmed)
  }
  return c.json({ messages: forClient(d.db.getMessages(convId)) })
}

/** Switches which version of a group is shown, with its whole downstream tail: the one left is frozen, the one entered
 *  restored. One transaction: a switch that failed partway left this branch's tail frozen with its version shown. */
function activateVersion(c: Context, d: Deps): Response {
  const { id: convId, msgId } = c.req.param()
  const msg = d.db.getMessage(msgId)
  if (!msg || msg.convId !== convId) return messageNotFound(c)
  if (!msg.variantGroup) return chatError(c, 400, 'invalid_input', 'Message has no alternate versions.')
  const busy = inflightRefusal(c, d, convId, STOP_FIRST)
  if (busy) return busy
  if (msg.isActive) return c.json({ messages: forClient(d.db.getMessages(convId)) })
  const currentActive = d.db.getMessageVariants(msg.variantGroup).find((v) => v.isActive)
  // A group with no active member is not on the shown branch: activating one would splice it into this branch.
  if (!currentActive) return chatError(c, 409, 'stale_message', STALE_MESSAGE)
  if (!switchVersion(d, convId, msg, currentActive)) return chatError(c, 500, 'internal', 'Could not switch branch.')
  return c.json({ messages: forClient(d.db.getMessages(convId)) })
}

function switchVersion(d: Deps, convId: string, entering: Message, leaving: Message): boolean {
  const group = entering.variantGroup!
  return d.db.transaction(() => {
    d.db.freezeTail(convId, leaving.seq, leaving.id)
    d.db.restoreTail(entering.id)
    return d.db.setActiveVariant(group, entering.id)
  })
}

/** Fork (GitHub #323): a new chat with this one's settings and its shown history up to and including `messageId`. Not
 *  from the reply being written (its text is not saved yet), and not of a Code session, which forks through its own
 *  route so the copy is a session too. */
async function forkConversation(c: Context, d: Deps, convId: string): Promise<Response> {
  const b = await readChatBody<{ messageId?: unknown }>(c)
  if (b instanceof Response) return b
  if (typeof b.messageId !== 'string' || !b.messageId) return chatError(c, 400, 'invalid_input', 'messageId is required.')
  const conv = d.db.getConversation(convId)
  if (!conv) return conversationNotFound(c)
  if (conv.kind === 'code') return chatError(c, 400, 'invalid_input', 'Fork a Code session from the Code screen.')
  if (forkRefused(d, convId, b.messageId)) {
    return chatError(c, 409, 'generation_in_flight', 'This reply is still being written. Wait for it to finish, or fork from an earlier message.')
  }
  const r = d.db.forkConversation(convId, b.messageId)
  if (!r.ok) return chatError(c, 404, 'not_found', r.reason === 'conversation_not_found' ? 'Conversation not found.' : 'That message is not in this chat.')
  return c.json(r.conversation, 201)
}
