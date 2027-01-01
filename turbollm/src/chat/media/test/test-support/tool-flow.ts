// Steps the generate-tool checks share (media-generation/chat checks.md: contract:mgch-tool-offer to
// flow:mgch-fork-unfinished, daemon halves): scripting one tool turn on model-script, answering its approval as the web
// bar does, reading the part frames and the tool result the model received, and the parent's queue and job reads.
// Built on the shared chat rig; waits count frames and events with a deadline, never sleep.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { JobRecord } from '../../../../media/test/test-support/contract-client'
import type { RenderScript } from '../../../../media/test/test-support/test-backend'
import { fixtureBytes } from '../../../../media/test/test-support/vectors'
import type { ChatMediaRig, GenerationPartView, MessageView } from './chat-media-rig'
import type { ChatTurn, TurnFrame } from './chat-turn'

/** How long a test waits for a frame or job that only the feature under test produces, so a red run ends quickly. */
export const FEATURE_DEADLINE_MS = 12_000

export const GENERATE_IMAGE = 'generate_image'
export const GENERATE_VIDEO = 'generate_video'

/** The fields both generate tools take (vector `mgch_tool_offer/to-001`); `generate_video` adds `length_s`. */
export const IMAGE_TOOL_FIELDS = ['prompt', 'size', 'negative_prompt', 'seed', 'steps', 'workflow', 'input_image'] as const

/** The result the existing approval gate gives a denied call (execute-with-approval.ts), which a denied generate call
 *  keeps unchanged (MGCH-C-002.3). */
export const DENIED_RESULT = 'Denied by user.'

const VIDEO_FIXTURE = fileURLToPath(new URL('../../../../media/test/fixtures/video-16x8-2s.mp4', import.meta.url))

/** A test-backend render whose output is the parent's 2 s video fixture (a video job's output). */
export function videoRender(extra: Partial<RenderScript> = {}): Partial<RenderScript> {
  return { outputs: [{ name: 'TurboLLM_00001_.mp4', declaredType: 'video/mp4', bytes: readFileSync(VIDEO_FIXTURE) }], ...extra }
}

/** `input-4x4.png` as the data URL a browser sends in a message's `images`. */
export function inputImageDataUrl(): string {
  return `data:image/png;base64,${fixtureBytes('input-4x4.png').toString('base64')}`
}

export interface ToolTurnScript {
  /** Text the model writes before the call. */
  before?: string
  call: string
  args: Record<string, unknown>
  /** The call's ID (also the job request key's last segment, SF-25). */
  id: string
  /** Text the model writes after the tool result (the next engine request). */
  after?: string
}

/** Scripts one tool turn on model-script: a round with the call, then a round answering the result. */
export function scriptToolTurn(rig: ChatMediaRig, turn: ToolTurnScript): void {
  rig.script.next(...(turn.before ? [{ text: turn.before }] : []), { call: turn.call, args: turn.args, id: turn.id })
  rig.script.next({ text: turn.after ?? 'ok' })
}

/** Scripts a tool turn and sends `text` to `convId`. */
export function sendToolTurn(rig: ChatMediaRig, convId: string, text: string, turn: ToolTurnScript): ChatTurn {
  scriptToolTurn(rig, turn)
  return rig.send(convId, { content: text })
}

/** The IDs of the turn's user message and assistant reply (its `meta` frame). */
export async function turnMeta(turn: ChatTurn): Promise<{ userMessageId: string; assistantMessageId: string }> {
  const meta = await turn.waitForEvent('meta', FEATURE_DEADLINE_MS)
  return { userMessageId: String(meta.data.userMessageId), assistantMessageId: String(meta.data.assistantMessageId) }
}

/** The `part_added` frame of the turn (the `nth`, from 0), failing at the deadline or when the turn ends without it. */
export async function partAdded(turn: ChatTurn, criterion: string, nth = 0): Promise<{ partId: string; jobId: string | null; frame: TurnFrame }> {
  const frame = await turn
    .waitFor((f) => f.event === 'part_added' && turn.named('part_added').indexOf(f) === nth, `${criterion}: part_added #${nth + 1}`, FEATURE_DEADLINE_MS)
    .catch((error: unknown) => assert.fail(`${criterion}: the reply got no generation part (part_added #${nth + 1}): ${(error as Error).message}`))
  const jobId = frame.data.jobId
  return { partId: String(frame.data.partId), jobId: typeof jobId === 'string' ? jobId : null, frame }
}

/** The job ID of the turn's `nth` part, asserted to exist. */
export async function partJob(turn: ChatTurn, criterion: string, nth = 0): Promise<string> {
  const { jobId } = await partAdded(turn, criterion, nth)
  assert.ok(jobId, `${criterion}: part_added #${nth + 1} carries no job ID`)
  return jobId
}

/** The `tool_call` frame announcing that call `callId` waits for an approval. */
export function approvalAsked(turn: ChatTurn, callId: string, deadlineMs = FEATURE_DEADLINE_MS): Promise<TurnFrame> {
  return turn.waitFor((f) => f.event === 'tool_call' && f.data.id === callId && f.data.status === 'awaiting_approval', `approval asked for ${callId}`, deadlineMs)
}

/** Whether the turn asked for an approval of any call. */
export function askedForApproval(turn: ChatTurn): boolean {
  return turn.named('tool_call').some((f) => f.data.status === 'awaiting_approval')
}

export type ApprovalDecision = 'allow' | 'deny' | 'allow_chat' | 'always_allow'

/** Answers a pending approval as the web approval bar does (`toolName` and `decision`, chat-routes.ts approve route). */
export async function answerApproval(rig: ChatMediaRig, convId: string, callId: string, toolName: string, decision: ApprovalDecision): Promise<void> {
  const path = `/api/v1/conversations/${encodeURIComponent(convId)}/tool-calls/${encodeURIComponent(callId)}/approve`
  const answer = await rig.json('POST', path, { toolName, decision })
  assert.equal(answer.status, 200, `${rig.opts.criterion}: ${decision} on ${callId} answered ${answer.status} ${JSON.stringify(answer.body)}`)
}

/** The tool result the model received for `callId`, as an object (the structured `mgch_tool_result` record). */
export function structuredResult(rig: ChatMediaRig, callId: string, criterion: string): Record<string, unknown> {
  const result = rig.script.toolResultFor(callId)
  assert.ok(result !== undefined, `${criterion}: the model received no tool result for ${callId}`)
  assert.ok(result !== null && typeof result === 'object' && !Array.isArray(result), `${criterion}: the tool result for ${callId} is not a structured record: ${JSON.stringify(result)}`)
  return result as Record<string, unknown>
}

/** The parent's record of `jobId`. */
export async function jobRecord(rig: ChatMediaRig, jobId: string): Promise<JobRecord> {
  const status = await rig.client.status(jobId)
  assert.equal(status.status, 200, `${rig.opts.criterion}: status of ${jobId} answered ${status.status} ${JSON.stringify(status.body)}`)
  return status.body.record
}

/** The message `messageId` of the chat as the conversation read returns it. */
export async function messageOf(rig: ChatMediaRig, convId: string, messageId: string): Promise<MessageView> {
  const message = (await rig.read(convId)).messages.find((m) => m.id === messageId)
  assert.ok(message, `${rig.opts.criterion}: message ${messageId} is not in chat ${convId}`)
  return message
}

/** The generation parts of message `messageId`, asserted to be present. */
export async function generationParts(rig: ChatMediaRig, convId: string, messageId: string, criterion: string): Promise<GenerationPartView[]> {
  const message = await messageOf(rig, convId, messageId)
  assert.ok(Array.isArray(message.generationParts), `${criterion}: message ${messageId} has no generationParts in the conversation read`)
  return message.generationParts
}

/** The media item IDs a done job stored. */
export async function jobMediaIds(rig: ChatMediaRig, jobId: string): Promise<string[]> {
  const status = await rig.client.status(jobId)
  return status.body.media_ids ?? status.body.record.media_ids
}

/** Sends a message carrying `input-4x4.png` and returns its stored attachment reference (`attachment:<id>`). */
export async function attachInputImage(rig: ChatMediaRig, convId: string): Promise<string> {
  rig.script.next({ text: 'I see it.' })
  const turn = await rig.send(convId, { content: 'here is a picture', images: [inputImageDataUrl()] }).finished()
  const { userMessageId } = await turnMeta(turn)
  const user = await messageOf(rig, convId, userMessageId)
  const reference = (user.attachments as string[] | undefined)?.[0]
  if (!reference?.startsWith('attachment:')) assert.fail(`${rig.opts.criterion}: precondition, the user message stores its image as an attachment reference`)
  return reference
}

/** A media item one tool turn generated in `convId`, with the reply that holds it. */
export interface GeneratedItem {
  mediaId: string
  jobId: string
  replyId: string
  /** `media:<mediaId>`, the reference a later call names it by. */
  reference: string
}

/** Runs one generate tool turn in `convId` to its job's end (done) and returns the item it stored. */
export async function generateInChat(rig: ChatMediaRig, convId: string, turn: ToolTurnScript, render: Partial<RenderScript> = {}): Promise<GeneratedItem> {
  rig.backend.next(render)
  const sent = sendToolTurn(rig, convId, 'make one', turn)
  const { assistantMessageId } = await turnMeta(sent)
  const jobId = await partJob(sent, `${rig.opts.criterion} precondition ${turn.id}`)
  const end = await rig.ended(jobId)
  assert.equal(end.data.state, 'done', `${rig.opts.criterion}: precondition, ${turn.id}'s job ends done`)
  await sent.finished()
  const [mediaId] = await jobMediaIds(rig, jobId)
  assert.ok(mediaId, `${rig.opts.criterion}: precondition, ${turn.id}'s job stored a media item`)
  return { mediaId, jobId, replyId: assistantMessageId, reference: `media:${mediaId}` }
}

/** Fills the parent's queue with `count` jobs from another chat: the first holds its render, the rest wait. */
export async function fillQueue(rig: ChatMediaRig, count: number): Promise<string[]> {
  const ids: string[] = []
  for (let i = 0; i < count; i++) ids.push(await rig.submitJob(`filler ${i}`, { holdBeforeStep: 0 }))
  return ids
}

/** Whether the engine reports a generation in flight (`GET /api/v1/activity`, `engineGenerating`). */
export async function engineGenerating(rig: ChatMediaRig): Promise<boolean> {
  const answer = await rig.json<{ engineGenerating?: boolean }>('GET', '/api/v1/activity')
  assert.equal(answer.status, 200, `${rig.opts.criterion}: the activity read answered ${answer.status}`)
  return answer.body.engineGenerating === true
}
