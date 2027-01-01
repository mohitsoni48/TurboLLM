// Reading jobs off the contract surface for the link-pair and autostart flows: the job ID of an accepted submission
// (a refusal or an unknown route fails the test, naming what was answered), stages as bare keys, and the end of a job
// as its end event carries it (plan section 5: `mgen.job` with `end`).
import assert from 'node:assert/strict'
import type { CallResult } from './contract-client'
import type { EventLog, ReceivedEvent } from './event-log'

/** The job ID of an accepted submission; anything else fails naming `what` and the answer. */
export function acceptedJobId(answer: CallResult<{ id: string }>, what: string): string {
  const id = answer.body?.id
  assert.ok(answer.status < 300 && answer.failure === null && typeof id === 'string', `${what}: not accepted, answered ${answer.status} ${JSON.stringify(answer.body)}`)
  return id
}

/** A stage as a bare key (`starting_backend`), whether the event carries it bare or as its string key. */
export function stageKey(event: ReceivedEvent): string | null {
  const stage = event.data.stage
  return typeof stage === 'string' ? stage.replace(/^mgen\.stage\./, '') : null
}

/** The stages one job's events carried, in order, consecutive repeats collapsed. */
export function stagesOf(log: EventLog, jobId: string): string[] {
  const stages: string[] = []
  for (const event of log.forJob(jobId)) {
    const stage = stageKey(event)
    if (stage !== null && stages.at(-1) !== stage) stages.push(stage)
  }
  return stages
}

/** The end of a job as its end event carries it. */
export interface JobEnd {
  state: string
  category: string | null
  reason: string | null
  mediaIds: string[]
}

export function jobEnd(event: ReceivedEvent): JobEnd {
  const end = (event.data.end ?? {}) as { category?: string; reason?: string; media_ids?: string[] }
  return { state: String(event.data.state), category: end.category ?? null, reason: end.reason ?? null, mediaIds: end.media_ids ?? [] }
}

/** Resolves when `awaited` does, but fails at once with the answer when `answer` comes back refused first (so a
 *  submission the daemon refuses does not wait out the deadline of a retry that will never come). */
export async function unlessRefused(awaited: Promise<void>, answer: Promise<CallResult<{ id: string }>>, what: string): Promise<void> {
  const refused = answer.then((a) => (a.status >= 300 || a.failure !== null ? a : new Promise<never>(() => undefined)))
  const first = await Promise.race([awaited.then(() => null), refused])
  if (first) acceptedJobId(first, what)
}
