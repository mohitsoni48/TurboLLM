// The run control group: Stop, a viewer of a chat's running reply, and how much of a reply its listener heard.
import type { Context, Hono } from 'hono'
import type { Deps } from '../../deps'
import { emitInvalidation } from '../../events/bus'
import { nonStringField } from '../../util/string-fields'
import { applyHeardToSavedReply } from '../audio-reply-turn'
import { isAudioAttachment } from '../attachments'
import type { HeardReport } from '../chat-turns'
import { applyHeardCharsToSavedReply } from '../heard-text-cut'
import { chatError, conversationNotFound, messageNotFound, readChatBody } from './chat-route-support'
import { respondWithChatRun } from './run-viewer'

const HEARD_REFUSED = 'Send one of heardMs (milliseconds, 0 or more) or heardChars (a whole number of characters, 0 or more).'

export function registerRunControlRoutes(app: Hono, d: Deps): void {
  // Stop is the one thing that stops a reply from a page now that closing it does not, so it also frees the chat at
  // once: a message sent right after Stop would otherwise get 409 until a slow tool call returned. `messageId` (what
  // the web UI sends): stop only that reply, and only while it still holds the chat. Without it, whatever holds the
  // chat is stopped. `stopped` says whether anything was.
  app.post('/api/v1/chat/stop', async (c) => {
    const b = await readChatBody<{ conversationId?: string; messageId?: string }>(c)
    if (b instanceof Response) return b
    const notString = nonStringField(b, ['conversationId', 'messageId'])
    if (notString) return chatError(c, 400, 'invalid_input', `${notString} must be a string.`)
    const convId = b.conversationId
    if (!convId) return chatError(c, 400, 'invalid_input', 'conversationId required.')
    const target = stopTarget(d, convId, b.messageId)
    if (target) d.chatTurns.stop(convId, target)
    return c.json({ ok: true, stopped: !!target })
  })

  app.post('/api/v1/conversations/:id/messages/:msgId/heard', (c) => reportHeard(c, d))

  // A viewer of a chat's running reply (the page reopened, or on another tab or device), or the rest of one it was
  // following (?run=<reply id>&fromSeq=<next seq>). Under the conversation gate, as every route under the chat.
  // Without `run`, it attaches only to a turn that still holds the chat; with `run`, it follows that reply to its end
  // while the daemon still has it (30 s after the end), and gets an empty stream after.
  app.get('/api/v1/conversations/:id/stream', (c) => {
    const convId = c.req.param('id')
    if (!d.db.getConversation(convId)) return conversationNotFound(c)
    const runId = c.req.query('run') || undefined
    const n = Number.parseInt(c.req.query('fromSeq') ?? '', 10)
    const fromSeq = Number.isFinite(n) && n >= 0 ? n : 0
    const latest = d.chatRuns.latestRun(convId)
    const holding = latest && !latest.ended && d.chatTurns.held(convId) === latest.ac ? latest : null
    const run = runId !== undefined ? (d.chatRuns.find(convId, runId) ?? null) : holding
    return respondWithChatRun(c, d, run, fromSeq, { synthMeta: true, audio: c.req.query('audio') === '1' })
  })
}

/** The entry Stop stops: whatever holds the chat, or only the reply `messageId` names while it holds it. */
function stopTarget(d: Deps, convId: string, messageId: string | undefined): AbortController | undefined {
  const ac = d.chatTurns.held(convId)
  if (!ac || messageId === undefined) return ac
  return !d.chatTurns.isCompaction(ac) && d.chatTurns.replyOf(ac) === messageId ? ac : undefined
}

/** How much of a reply its listener heard before interrupting it (arch 3.3, 4.1): a spoken reply reports the
 *  milliseconds of its clip heard, a text reply read aloud the Markdown characters heard (ADR-500). While it is still
 *  generating the report is noted and the turn applies it as it saves (`pending`); once saved it is applied to the
 *  row (`saved`, announced so every open page refetches), unless a cut as small was already applied (`unchanged`). The
 *  body is read before the message: the row must be read in the same synchronous stretch as the running check. */
async function reportHeard(c: Context, d: Deps): Promise<Response> {
  const { id: convId, msgId } = c.req.param()
  const b = await readChatBody<{ heardMs?: unknown; heardChars?: unknown }>(c)
  if (b instanceof Response) return b
  const report = heardReportOf(b)
  if (!report) return chatError(c, 400, 'invalid_input', HEARD_REFUSED)
  if (!d.db.getConversation(convId)) return conversationNotFound(c)
  const msg = d.db.getMessage(msgId)
  if (!msg || msg.convId !== convId) return messageNotFound(c)
  if (msg.role !== 'assistant') return chatError(c, 400, 'invalid_input', 'Only a reply is heard.')
  // The kind is checked before anything is noted, so a report of the other kind is refused while the reply runs too.
  const kind = d.chatTurns.runningReplyKind(msgId) ?? (msg.attachments.some(isAudioAttachment) ? 'spoken' : 'text')
  if ('ms' in report && kind === 'text') return chatError(c, 409, 'not_spoken_reply', 'This reply was not spoken.')
  if ('chars' in report && kind === 'spoken') return chatError(c, 409, 'spoken_reply', 'This reply was spoken: report heardMs.')
  if (d.chatTurns.isReplyRunning(msgId)) {
    d.chatTurns.noteHeard(msgId, report)
    return c.json({ ok: true, applied: 'pending' })
  }
  const applied = 'ms' in report ? await applyHeardToSavedReply(d, msg, report.ms) : applyHeardCharsToSavedReply(d, msg, report.chars)
  if (applied === 'saved') emitInvalidation(`conversation:${convId}`)
  return c.json({ ok: true, applied })
}

/** A heard report's body: exactly one of `heardMs` (a number, 0 or more) and `heardChars` (a whole number, 0 or more);
 *  undefined for anything else. */
function heardReportOf(b: { heardMs?: unknown; heardChars?: unknown }): HeardReport | undefined {
  if (b.heardMs !== undefined && b.heardChars !== undefined) return undefined
  if (typeof b.heardMs === 'number' && Number.isFinite(b.heardMs) && b.heardMs >= 0) return { ms: b.heardMs }
  if (typeof b.heardChars === 'number' && Number.isInteger(b.heardChars) && b.heardChars >= 0) return { chars: b.heardChars }
  return undefined
}
