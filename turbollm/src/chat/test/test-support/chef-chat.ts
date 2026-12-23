// Steps the CHEF chat checks share, on the media-generation/chat rig (chat-media-rig.ts): a chat whose reply is held
// streaming by model-script, a finished forced reply with its one generation part, a full parent queue, and the
// `error` object of a refused answer. Waits count frames and requests with a deadline, never sleep.
import assert from 'node:assert/strict'
import type { ChatMediaRig, Sender } from '../../media/test/test-support/chat-media-rig'
import type { ChatTurn } from '../../media/test/test-support/chat-turn'
import { type AcceptedForcedSend, sendForced } from '../../media/test/test-support/forced-send'
import { fillQueue } from '../../media/test/test-support/tool-flow'
import { MGEN_VALUES } from '../../../media/test/test-support/vectors'

/** The in-flight refusal text of the send and continue routes today (vector chef_refusal_body rb-002). */
export const SEND_IN_FLIGHT_MESSAGE = 'A generation is already running for this conversation.'
/** The in-flight refusal text of the deactivate-only regenerate and compact routes today. */
export const STOP_FIRST_MESSAGE = 'Stop generation first.'

/** Sends `content` to `conv` with model-script holding its first chunk, so the reply streams until released; resolves
 *  once the model has the request (the chat slot is held). */
export async function heldReply(rig: ChatMediaRig, conv: string, content = 'first'): Promise<ChatTurn> {
  const requestsBefore = rig.script.requests.length
  rig.script.next({ text: 'Thinking about it at some length before answering.', hold: true }, { text: ' Done.' })
  const turn = rig.send(conv, { content })
  await turn.waitForEvent('meta')
  await rig.script.waitForRequests(requestsBefore + 1)
  return turn
}

/** A forced `/image` send in `conv` whose job has ended and whose run has finished. */
export async function finishedForcedReply(rig: ChatMediaRig, conv: string, content = '/image a red fox', sender: Sender = {}): Promise<AcceptedForcedSend> {
  const forced = await sendForced(rig, conv, { content }, sender)
  await rig.ended(forced.jobId)
  await forced.turn.finished()
  return forced
}

/** Fills the parent's queue to value:mgen.queue.max_jobs with held jobs from another chat. */
export function fillQueueToMax(rig: ChatMediaRig): Promise<string[]> {
  return fillQueue(rig, MGEN_VALUES.queueMaxJobs)
}

/** The `error` object of a refused turn or JSON answer. */
export function errorOf(body: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const error = body?.error
  assert.ok(error !== null && typeof error === 'object', `the answer carries an error object: ${JSON.stringify(body)}`)
  return error as Record<string, unknown>
}

/** A refused turn's status and `error`, after the answer has been read. */
export async function refusalOf(turn: ChatTurn): Promise<{ status: number; error: Record<string, unknown> }> {
  await turn.finished()
  return { status: turn.status, error: errorOf(turn.json) }
}

/** The number of messages `conv` shows. */
export async function messageCount(rig: ChatMediaRig, conv: string): Promise<number> {
  return (await rig.read(conv)).messages.length
}
