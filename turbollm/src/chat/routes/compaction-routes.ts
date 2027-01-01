// The compaction group (ADR-420): the header's manual compaction and its Undo. Auto-compaction is the same underlying
// compactConversation call, made by a turn before it builds its messages (send-turn/run-turn.ts).
import type { Context, Hono } from 'hono'
import type { Deps } from '../../deps'
import { reloadFailedMessage } from '../../media/chat-hold'
import { nonStringField } from '../../util/string-fields'
import { compactConversation } from '../chat-compaction'
import type { ChatUpstream } from '../chat-upstream'
import { resolveChatUpstreamAfterHold } from '../held-chat-model'
import { COMPACTING_MESSAGE, slotRefusal } from '../send-turn/turn-refusal'
import { chatError, conversationNotFound, readChatBody, refusalAnswer } from './chat-route-support'

export function registerCompactionRoutes(app: Hono, d: Deps): void {
  app.post('/api/v1/conversations/:id/compact', (c) => compact(c, d, c.req.param('id')))

  // Undo: nulls the three compaction columns; no message is touched. Not while a compaction runs (this route's, or a
  // turn's own auto-compaction): it stores its summary when it ends, over the columns cleared here. A turn past its
  // compaction stores none, so Undo still goes ahead while a reply streams.
  app.delete('/api/v1/conversations/:id/compact', (c) => {
    const convId = c.req.param('id')
    if (!d.db.getConversation(convId)) return conversationNotFound(c)
    const held = d.chatTurns.held(convId)
    if (held && (d.chatTurns.isCompaction(held) || d.chatTurns.isAutoCompacting(held))) return chatError(c, 409, 'compaction_in_progress', COMPACTING_MESSAGE)
    d.db.clearConversationCompaction(convId)
    return c.json(d.db.getConversation(convId)!)
  })
}

/** Summarises on the upstream the request's `model` resolves to, the picker's current selection as the turn routes
 *  read it (a Turbo Link chat summarises on its host), never the conversation's frozen modelKey. The compaction holds
 *  the conversation's slot as a turn does until it ends, tagged, so what it holds back answers
 *  compaction_in_progress; Stop, the kill switches and deleting the chat abort it too. */
async function compact(c: Context, d: Deps, convId: string): Promise<Response> {
  if (!d.db.getConversation(convId)) return conversationNotFound(c)
  const b = await readChatBody<{ model?: string }>(c)
  if (b instanceof Response) return b
  if (nonStringField(b, ['model'])) return chatError(c, 400, 'invalid_input', 'model must be a string.')
  const upstream = await compactionUpstream(c, d, b.model)
  if (upstream instanceof Response) return upstream
  const ac = new AbortController()
  const claimed = d.chatTurns.claimForCompaction(convId, ac)
  if ('heldBy' in claimed) return refusalAnswer(c, slotRefusal(d.chatTurns, claimed.heldBy, 'Stop generation first.'))
  try {
    // A stopped reply still unwinding is summarised only as far as it was heard (ADR-500).
    await compactConversation(d, convId, { upstream, signal: ac.signal, pendingHeardChars: (replyId) => d.chatTurns.pendingHeardChars(replyId) })
  } catch (e) {
    const code = e instanceof Error ? e.message : 'compaction_failed'
    if (code === 'nothing_to_compact') return chatError(c, 400, 'nothing_to_compact', 'Not enough history yet to compact.')
    return chatError(c, 500, 'compaction_failed', 'Could not summarize this conversation.')
  } finally {
    d.chatTurns.release(convId, ac)
  }
  return c.json(d.db.getConversation(convId)!)
}

/** Where a manual compaction summarises, or its refusal. Held, not refused, while the chat model is out for media
 *  generation (MGEN-C-031); when the model did not come back it ends as a held turn does (MGEN-C-033). */
async function compactionUpstream(c: Context, d: Deps, model: string | undefined): Promise<ChatUpstream | Response> {
  const { resolved, hold } = await resolveChatUpstreamAfterHold(d, model, c.req.raw.signal)
  if (resolved.ok) return resolved.upstream
  return hold ? chatError(c, 503, 'reload_failed', reloadFailedMessage(hold)) : chatError(c, resolved.status, resolved.code, resolved.message)
}
