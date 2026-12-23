// What a continue sets aside before its turn runs, once its slot is taken: Save & Resend's (`edit`) question gets its
// new version, and Regenerate's (`regenerate`) reply is deactivated, each only once nothing before refused the turn.
// Sent first as their own requests, a refusal (a Turbo Link machine asleep, the model gone) left the branch ending on
// an unanswered question or a deactivated reply with no switcher to bring it back. What the engine refuses once the
// turn started is put back by the turn (chat-generation.ts restoreSetAside).
import type { ChatUpstream } from '../chat-upstream'
import type { Conversation, ConversationStore, Message } from '../db'
import { voiceRecordingRefusal } from '../send-turn/resolve-upstream'
import type { TurnRefusal } from '../send-turn/turn-refusal'
import { branchEditedQuestion, STALE_MESSAGE } from './chat-route-support'

export interface ContinueAsk {
  regenerate?: boolean
  /** With `regenerate`: the reply the client shows last, the one it means to replace. */
  messageId?: string
  /** Save & Resend: the question to give a new version and answer. */
  edit?: { messageId?: string; content?: string }
}

/** What the continue's turn answers, and what it set aside to do so. */
export interface ContinuePlan {
  question: Message
  /** The variant group the new reply joins, for the ‹ 1/2 › switcher. */
  variantGroup: string | undefined
  replacedId?: string
  edited?: { from: string; to: string }
}

type Refused = { refusal: TurnRefusal }

const STALE_REPLY_MESSAGE = 'This reply is no longer the last message on the shown branch: the chat changed in another tab or device.'

/** The plan, or the refusal. `upstream` is unset for a held turn, which asks whether its model hears a voice
 *  recording once the model is back. Changes `conv.messages` to the branch the turn answers from. */
export function setAsideForContinue(db: ConversationStore, conv: Conversation, ask: ContinueAsk, upstream: ChatUpstream | undefined): ContinuePlan | Refused {
  const unheard = (m: Message) => (upstream ? voiceRecordingRefusal(m, upstream) : null)
  let edited: ContinuePlan['edited']
  if (ask.edit) {
    const branched = branchForEdit(db, conv.id, ask, unheard)
    if ('refusal' in branched) return branched
    edited = branched.edited
    conv.messages = db.getMessages(conv.id)
  }
  const question = (conv.messages ?? []).filter((m) => m.role === 'user').at(-1)
  if (!question) return refused(400, 'no_user_message', 'No user message to respond to.')
  const voiceRefusal = unheard(question)
  if (voiceRefusal) return { refusal: voiceRefusal }
  const replaced = ask.regenerate ? (conv.messages ?? []).at(-1) : undefined
  // A stale tab or another device still showing an older last reply would otherwise replace one it never showed.
  // Without `messageId` (API clients), the last row is replaced, as before.
  if (ask.regenerate && ask.messageId != null && ask.messageId !== replaced?.id) return refused(409, 'stale_message', STALE_REPLY_MESSAGE)
  return { question, edited, ...setAsideReply(db, conv, replaced, question) }
}

/** Save & Resend's new version of the question, only a question on the shown branch, keeping its clips. */
function branchForEdit(db: ConversationStore, convId: string, ask: ContinueAsk, unheard: (m: Message) => TurnRefusal | null): { edited: { from: string; to: string } } | Refused {
  if (ask.regenerate) return refused(400, 'invalid_input', 'edit and regenerate cannot be combined.')
  const content = typeof ask.edit?.content === 'string' ? ask.edit.content.trim() : ''
  if (!content) return refused(400, 'invalid_input', 'content required.')
  const msg = typeof ask.edit?.messageId === 'string' ? db.getMessage(ask.edit.messageId) : null
  if (!msg || msg.convId !== convId) return refused(404, 'not_found', 'Message not found.')
  if (msg.role !== 'user') return refused(400, 'invalid_input', 'Only a question can be edited and resent.')
  if (!msg.isActive) return refused(409, 'stale_message', STALE_MESSAGE)
  const voiceRefusal = unheard(msg)
  if (voiceRefusal) return { refusal: voiceRefusal }
  return { edited: { from: msg.id, to: branchEditedQuestion(db, convId, msg, content).id } }
}

/** Regenerate: the reply it replaces is deactivated, and the new placeholder joins its variant group (deactivateMessage
 *  creates one if it had none). Not the row right after the question: with two replies in a row (a routine's tool-call
 *  round, then its answer) that row is the first one, still active. */
function setAsideReply(db: ConversationStore, conv: Conversation, replaced: Message | undefined, question: Message): Pick<ContinuePlan, 'variantGroup' | 'replacedId'> {
  if (replaced?.role !== 'assistant') return { variantGroup: regeneratedVariantGroup(db, conv.id, question.seq) }
  db.deactivateMessage(replaced.id)
  conv.messages = conv.messages!.filter((m) => m.id !== replaced.id)
  return { replacedId: replaced.id, variantGroup: db.getMessage(replaced.id)!.variantGroup! }
}

/** The variant group for a Regenerate that sets no reply aside itself: that of a reply an earlier POST /regenerate
 *  deactivated (API clients), if any. The message right after the active tail at `seq`, not the globally highest seq:
 *  a conversation with more than one branch point has unrelated inactive messages in other branches. */
function regeneratedVariantGroup(db: ConversationStore, convId: string, seq: number): string | undefined {
  const priorVariant = db.getNextMessageAfterSeq(convId, seq)
  return priorVariant && priorVariant.role === 'assistant' && !priorVariant.isActive ? (priorVariant.variantGroup ?? priorVariant.id) : undefined
}

function refused(status: TurnRefusal['status'], code: string, message: string): Refused {
  return { refusal: { status, code, message } }
}
