// A forced generation (MGCH-C-010, MGCH-C-016.2, MGCH-C-020, MGCH-C-040.1, MGCH-C-055, MGCH-C-080.1, MGCH-C-081.1):
// the request is checked and submitted before anything is stored, then the reply is stored with its one part in one
// transaction (with the question, a new version or a new branch, as the caller stores it). A setup refusal stores the
// part with no job and the refusal; any other refusal stores nothing. The reply's run streams `part_added`, the job's
// frames and `done`, and ends with the job: a forced reply never holds its chat (SF-21) and never asks the model.
import { randomUUID } from 'node:crypto'
import type { Deps } from '../../deps'
import type { ChatRun } from '../chat-runs'
import type { Message } from '../db'
import type { ChatMediaPort } from './chat-media-port'
import { logGenerationJob } from './chat-media-log'
import type { GenerationPart } from './domain/generation-part'
import { isSetupCategory } from './domain/setup-card'
import type { GenerateMode } from './domain/tool-call'
import { messageView } from './generation-parts-store'
import { JobFollower, streamPartJob } from './part-stream'
import { settlePart } from './part-settle'

/** What a forced generation submits. */
export interface ForcedSubmission {
  convId: string
  mode: GenerateMode
  prompt: string
  /** The submission fields besides mode and prompt (generation-fields.ts). */
  fields: Record<string, unknown>
  image: Uint8Array | null
  /** The chat reference of the input image (`attachment:<id>` or `media:<id>`), kept for Retry and Regenerate. */
  inputRef: string | null
  requestKey: string | null
  identity: string
  /** `image` or `video`, as the turn's log line names the output choice. */
  output: string
}

/** Stores the reply `replyId` holding `part` (and whatever the caller stores with it), inside the transaction; answers
 *  the question the reply answers. */
export type StoreForced = (replyId: string, part: GenerationPart) => { userMessageId: string }

export type ForcedAnswer = { refused: { status: number; body: unknown } } | { run: ChatRun }

const REFUSAL_STATUS: Record<string, number> = { invalid_input: 400, permission_denied: 403, queue_full: 429, mode_not_served: 422 }

/** The parent's refusal of `category` as a forced send's answer. */
export function forcedRefusal(port: ChatMediaPort, category: string, extra: Parameters<ChatMediaPort['refusalBody']>[1] = {}): ForcedAnswer {
  return { refused: { status: REFUSAL_STATUS[category] ?? 503, body: port.refusalBody(category, extra) } }
}

export async function submitForced(d: Deps, port: ChatMediaPort, sub: ForcedSubmission, store: StoreForced): Promise<ForcedAnswer> {
  const replyId = randomUUID()
  const requested: Record<string, unknown> = { mode: sub.mode, prompt: sub.prompt, ...sub.fields }
  const origin = { kind: 'chat', conversation: sub.convId, message: replyId }
  const intake = await port.intake({ ...requested, origin, ...(sub.requestKey ? { request_key: sub.requestKey } : {}) }, sub.image)
  if (!intake.ok) return forcedRefusal(port, 'invalid_input', { fields: intake.fields })
  const follower = new JobFollower(port)
  const outcome = await port.submit(intake.request, sub.identity)
  if (!outcome.ok && !isSetupCategory(outcome.category)) {
    follower.close()
    return forcedRefusal(port, outcome.category, { machine: outcome.machine, fields: outcome.fields })
  }
  const part: GenerationPart = {
    partId: randomUUID(),
    origin: 'forced',
    kind: 'owning',
    jobId: outcome.ok ? outcome.id : null,
    lastState: outcome.ok ? outcome.state : 'refused',
    requested: { ...requested, ...(sub.inputRef ? { input_image: sub.inputRef } : {}) },
    mediaItems: [],
    refusal: outcome.ok ? null : { category: outcome.category, reason: refusalReason(port, outcome.category, outcome.machine) },
    ...(sub.requestKey ? { requestKey: sub.requestKey } : {}),
  }
  const meta = d.db.transaction(() => {
    const { userMessageId } = store(replyId, part)
    if (part.jobId) port.referenceJob(replyId, part.jobId, port.status(part.jobId)?.media_ids ?? [])
    return { userMessageId, assistantMessageId: replyId }
  })
  if (part.jobId) logGenerationJob(d, part.jobId, sub.output, sub.prompt)
  return { run: startForcedRun(d, port, follower, sub.convId, meta, part) }
}

/** A forced reply's run again (a request-key replay, MGCH-C-016.2): the live run when there is one, else a new run that
 *  follows the part's job from where it stands. */
export function replayForced(d: Deps, port: ChatMediaPort, convId: string, reply: Message, question: Message | null, part: GenerationPart): ForcedAnswer {
  const live = d.chatRuns.find(convId, reply.id)
  if (live && !live.ended) return { run: live }
  const meta = { userMessageId: question?.id ?? '', assistantMessageId: reply.id }
  return { run: startForcedRun(d, port, new JobFollower(port), convId, meta, part) }
}

function startForcedRun(d: Deps, port: ChatMediaPort, follower: JobFollower, convId: string, meta: { userMessageId: string; assistantMessageId: string }, part: GenerationPart): ChatRun {
  const { run, sink } = d.chatRuns.start(convId, new AbortController(), meta)
  const replyId = meta.assistantMessageId
  const turn = async () => {
    await sink({ event: 'part_added', data: { partId: part.partId, jobId: part.jobId, origin: part.origin, state: part.lastState, ...(part.refusal ? { refusal: part.refusal } : {}) } })
    if (part.jobId) {
      const end = await streamPartJob(follower, sink, part.partId, part.jobId)
      settlePart(d.db, replyId, part.partId, part.jobId, end)
    }
    const message = d.db.getMessage(replyId)
    await sink({ event: 'done', data: { message: message ? messageView(port, message) : null } })
  }
  void turn()
    .catch(async (error: unknown) => {
      console.error(`[chat] forced generation reply ${replyId} failed`, error)
      await sink({ event: 'error', data: { code: 'turn_failed', message: 'The reply could not be generated.' } })
    })
    .finally(() => {
      follower.close()
      d.chatRuns.end(run)
    })
  return run
}

function refusalReason(port: ChatMediaPort, category: string, machine?: string): string {
  return port.refusalBody(category, { machine }).error.reason
}
