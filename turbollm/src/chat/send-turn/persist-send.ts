// The send's persist step (route-modules RTMD-C-103, RTMD-C-014.7): the clips and images saved, then the
// conversation read again, the busy check and the claim of its slot in one synchronous step, then the question and
// placeholder rows. A refused send writes no row.
import { randomUUID } from 'node:crypto'
import type { ChatTurns } from '../chat-turns'
import type { Conversation, Message } from '../db'
import type { PendingHeardChars } from '../heard-text-cut'
import type { TurnPorts } from './turn-ports'
import { slotRefusal, type TurnRefusal } from './turn-refusal'
import type { SendNeeds } from './validate-send'

export const BUSY_MESSAGE = 'A generation is already running for this conversation.'

/** What a stored send hands its run: its slot, the conversation as read at the claim, and its two rows. */
export interface PersistedSend {
  ac: AbortController
  conv: Conversation
  userMsg: Message
  assistantMsg: Message
  /** The turn's clips and images as the references the question row names. */
  storedMedia: string[]
  /** Stopped replies still unwinding, read with the conversation: the history is cut to what was heard of them. */
  pendingHeardChars: PendingHeardChars
}

export async function persistSend(ports: TurnPorts, convId: string, needs: SendNeeds): Promise<PersistedSend | { refusal: TurnRefusal }> {
  // Each image and clip to its file before the row names it (attachments.ts). Before the conversation is read again
  // and the busy check, so nothing they decide goes stale across this await.
  const storedMedia = await ports.store.attachments.save([...needs.images, ...needs.audio])
  const conv = ports.store.getConversation(convId, true)
  if (!conv) return { refusal: { status: 404, code: 'not_found', message: 'Conversation not found.' } }
  const pendingHeardChars = ports.turns.pendingHeardSnapshot()
  await ports.turns.readyToClaim()
  // The slot is taken or refused in one step, before any row is written (CHEF-C-051): no await between.
  const ac = new AbortController()
  const placeholderId = randomUUID()
  const claimed = ports.turns.claim(convId, ac, placeholderId)
  if ('heldBy' in claimed) return { refusal: slotRefusal(ports.turns, claimed.heldBy, BUSY_MESSAGE) }
  // Only the typed text is stored as content; images and voice clips are kept in attachments, and the documents'
  // text in docContext so /continue can send this turn again with it.
  const rows = addingRows(ports.turns, convId, ac, () => ({
    userMsg: ports.store.addMessage(convId, 'user', needs.content, { attachments: storedMedia, textAttachments: needs.textAttachments, docContext: needs.docContext }),
    assistantMsg: ports.store.addMessage(convId, 'assistant', '', { id: placeholderId, stats: { aborted: false } }),
  }))
  if (needs.voiceTurn) ports.turns.noteVoiceTurn(convId)
  ports.turns.beginReply(rows.assistantMsg.id, needs.replyAudio ? 'spoken' : 'text')
  return { ac, conv, ...rows, storedMedia, pendingHeardChars }
}

/** Adds a turn's rows once its slot is taken; a failed write frees the slot before it is rethrown. */
export function addingRows<T>(turns: ChatTurns, convId: string, ac: AbortController, add: () => T): T {
  try {
    return add()
  } catch (error) {
    turns.release(convId, ac)
    throw error
  }
}
