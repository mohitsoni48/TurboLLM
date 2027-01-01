// What the daemon checks of the forced send (contract:mgch-forced-commands, -output-choice, -reply-parts, -turn-stream
// and the card, setup, wait and branch flows) read from one accepted forced send: its `meta` and `part_added` frames
// (the shared wire assumptions of the plan, section 5), the reply's stored generation part, and the parent's job
// record. Every wait has a deadline; the frames of a feature that does not exist yet are waited for with a short one,
// so a red run fails on the missing frame rather than on a harness timeout.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { toSkillMd } from '../../../../agents/skills'
import { writeFileAtomicSync } from '../../../../util/atomic-write'
import type { JobRecord, JobSnapshot } from '../../../../media/test/test-support/contract-client'
import type { ChatMediaRig, GenerationPartView, MessageView, Sender } from './chat-media-rig'
import type { ChatTurn, TurnFrame } from './chat-turn'

/** How long a frame or record the forced send adds may take to appear: the backend answers at once in these checks. */
export const FEATURE_DEADLINE_MS = 10_000

/** One forced send the daemon accepted: the run's IDs, the part it opened and the job that part names. */
export interface AcceptedForcedSend {
  turn: ChatTurn
  userMessageId: string
  assistantMessageId: string
  partId: string
  jobId: string
  partAdded: TurnFrame
}

/** Sends `body` to `convId` and waits for the forced send's `meta` and `part_added` frames. */
export async function sendForced(rig: ChatMediaRig, convId: string, body: Record<string, unknown>, sender: Sender = {}): Promise<AcceptedForcedSend> {
  return acceptedForcedSend(rig.send(convId, body, sender))
}

/** The IDs a forced turn (a send, a /continue, a reattached stream) announced in its `meta` and `part_added` frames. */
export async function acceptedForcedSend(turn: ChatTurn): Promise<AcceptedForcedSend> {
  const partAdded = await turn.waitForEvent('part_added', FEATURE_DEADLINE_MS)
  const meta = await turn.waitForEvent('meta', FEATURE_DEADLINE_MS)
  const jobId = partAdded.data.jobId
  assert.equal(typeof jobId, 'string', `part_added names the job it opened: ${JSON.stringify(partAdded.data)}`)
  return {
    turn,
    userMessageId: String(meta.data.userMessageId),
    assistantMessageId: String(meta.data.assistantMessageId),
    partId: String(partAdded.data.partId),
    jobId: jobId as string,
    partAdded,
  }
}

/** The stored message `messageId` of `convId` (any branch shown). */
export async function storedMessage(rig: ChatMediaRig, convId: string, messageId: string): Promise<MessageView> {
  const { messages } = await rig.read(convId)
  const message = messages.find((m) => m.id === messageId)
  assert.ok(message, `chat ${convId} shows message ${messageId}; it shows [${messages.map((m) => `${m.role}:${m.id}`).join(', ')}]`)
  return message
}

/** The one generation part of a reply; fails unless the reply holds exactly one. */
export function onlyGenerationPart(reply: MessageView): GenerationPartView {
  const parts = reply.generationParts ?? []
  assert.equal(parts.length, 1, `reply ${reply.id} holds exactly one generation part: ${JSON.stringify(reply.generationParts)}`)
  return parts[0]
}

/** The parent's job snapshot of `jobId` with its record. */
export async function jobSnapshot(rig: ChatMediaRig, jobId: string): Promise<JobSnapshot> {
  const status = await rig.client.status(jobId)
  assert.equal(status.status, 200, `the parent reads job ${jobId}: ${JSON.stringify(status.body)}`)
  return status.body
}

export async function jobRecord(rig: ChatMediaRig, jobId: string): Promise<JobRecord> {
  return (await jobSnapshot(rig, jobId)).record
}

/** The request key the chat gives a forced send's job (SF-25): the client key namespaced by the chat. */
export function forcedRequestKey(convId: string, clientKey: string): string {
  return `chat:${convId}:${clientKey}`
}

/** IDs of every job the parent announced on the event channel so far, in first-seen order. */
export function announcedJobIds(rig: ChatMediaRig): string[] {
  return [...new Set(rig.log.named('mgen.job').map((e) => String(e.data.id)))]
}

/** Writes skill `id` straight into the skill library, as a skill that existed before this version (skill driver seed). */
export function seedSkill(rig: ChatMediaRig, id: string, instructions: string): void {
  const dir = join(rig.daemon.dataDir, 'skills', id)
  mkdirSync(dir, { recursive: true })
  writeFileAtomicSync(join(dir, 'SKILL.md'), toSkillMd({ name: id, description: `Seeded skill ${id}`, instructions, tools: [] }))
}

/** The text of the last user message of a model request (string content or the text parts of a multimodal one). */
export function lastUserText(request: { messages: { role: string; content: unknown }[] }): string {
  const user = request.messages.filter((m) => m.role === 'user').at(-1)
  if (!user) return ''
  if (typeof user.content === 'string') return user.content
  if (!Array.isArray(user.content)) return ''
  return (user.content as { type?: string; text?: string }[])
    .filter((p) => p.type === 'text')
    .map((p) => p.text ?? '')
    .join('')
}

/** A data URL of PNG bytes, as the web UI sends an attached image in `images`. */
export function pngDataUrl(bytes: Uint8Array): string {
  return `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`
}
