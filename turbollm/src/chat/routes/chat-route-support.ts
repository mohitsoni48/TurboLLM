// What every chat route group shares (route-modules RTMD-C-102): the error answer, the body reading, the in-flight
// refusal, the client view of messages, the edit-branching transaction and the paged list read.
import type { Context } from 'hono'
import { MALFORMED_JSON_MESSAGE, readJsonRequest } from '../../api/request-body'
import type { Deps } from '../../deps'
import { chatRefusalBody } from '../chat-refusal'
import type { ConversationStore, Message, PageOpts } from '../db'
import { InvalidCursorError } from '../db'
import { slotRefusal, type TurnRefusal } from '../send-turn/turn-refusal'

// 503 joined the set with Turbo Link: a linked machine that is offline, or no longer advertising the model, is a
// REMOTE availability failure, not a local 409. 403: a remote-access token is authenticated but refused an action.
export type ChatStatus = 200 | 201 | 202 | 400 | 403 | 404 | 409 | 413 | 500 | 503

export const STALE_MESSAGE = 'This message is no longer on the shown branch: the chat changed in another tab or device.'

export function chatError(c: Context, status: ChatStatus, code: string, message: string): Response {
  return c.json(chatRefusalBody(code, message), status)
}

/** A send-turn step's refusal as the request's answer. */
export function refusalAnswer(c: Context, refusal: TurnRefusal): Response {
  return chatError(c, refusal.status, refusal.code, refusal.message)
}

export function conversationNotFound(c: Context): Response {
  return chatError(c, 404, 'not_found', 'Conversation not found.')
}

export function messageNotFound(c: Context): Response {
  return chatError(c, 404, 'not_found', 'Message not found.')
}

/** The answer to a body that is not JSON (RTMD-C-011). */
export function malformedBody(c: Context): Response {
  return chatError(c, 400, 'invalid_input', MALFORMED_JSON_MESSAGE)
}

/** The request's JSON body as sent (any JSON type, as the chat routes always read it), `{}` for no body, or the
 *  malformed-body answer. */
export async function readChatBody<T>(c: Context): Promise<T | Response> {
  const reading = await readJsonRequest(c.req.raw)
  if (reading.kind === 'malformed') return malformedBody(c)
  return (reading.kind === 'value' ? reading.value : {}) as T
}

/** The 409 for a chat whose in-flight slot is taken, or null when it is free. */
export function inflightRefusal(c: Context, d: Deps, convId: string, turnMessage: string): Response | null {
  const held = d.chatTurns.held(convId)
  return held ? refusalAnswer(c, slotRefusal(d.chatTurns, held, turnMessage)) : null
}

/** One page of a keyset-paged list, from the request's ?limit and ?cursor, or the 400 a cursor the list never
 *  issued gets. */
export function listPage<T>(c: Context, read: (page: PageOpts) => T): T | Response {
  try {
    return read({ limit: Number(c.req.query('limit')), cursor: c.req.query('cursor') })
  } catch (e) {
    if (e instanceof InvalidCursorError) return chatError(c, 400, 'invalid_cursor', 'That cursor is not one this list issued.')
    throw e
  }
}

/** Messages as the chat routes return them: without `docContext`, the attached documents' full text. It is stored so
 *  a Regenerate or a Save & Resend can send the turn again with its documents; no client reads it, and the chat shows
 *  a document by its name (`textAttachments`). Returned, every poll of a chat sent the full text of every document. */
export function forClient(messages: Message[]): Message[] {
  return messages.map((m) => {
    if (m.docContext === undefined) return m
    const { docContext: _docText, ...rest } = m
    return rest
  })
}

/** Edit-and-resend's branch (GitHub #52): the question `msg` and everything after it are frozen, not deleted, and
 *  `content` becomes the question's newest version, with the same images and documents. Shared by PUT
 *  /messages/:msgId and /continue { edit }. One transaction: an addMessage that failed after the freeze left the
 *  question and its tail deactivated with no new version shown in their place. Returns the new version. */
export function branchEditedQuestion(db: ConversationStore, convId: string, msg: Message, content: string): Message {
  return db.transaction(() => {
    db.freezeTail(convId, msg.seq, msg.id)
    db.deactivateMessage(msg.id)
    const variantGroup = db.getMessage(msg.id)!.variantGroup!
    return db.addMessage(convId, 'user', content, { variantGroup, attachments: msg.attachments, textAttachments: msg.textAttachments, docContext: msg.docContext })
  })
}
