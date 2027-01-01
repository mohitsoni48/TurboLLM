// Shared pieces of the progress, cancel, output and restart tests (group G2b): one scenario run shared by the tests
// of one method, teardown in reverse order, job answers and end events read the way the plan names them (plan
// section 5: submit answers `{ id, state, jobs_ahead }`, `mgen.job` carries `end` once the job has ended).
import assert from 'node:assert/strict'
import type { CallResult } from './contract-client'
import type { EventLog, ReceivedEvent } from './event-log'

/** How long one undo step (a daemon stop with a job still held, say) may take before teardown reports it. */
const TEARDOWN_STEP_DEADLINE_MS = 30_000

/** Undo steps run last-in first-out, every one of them even when an earlier one fails or hangs. */
export class Teardown {
  private readonly steps: (() => unknown)[] = []

  add(step: () => unknown): void {
    this.steps.push(step)
  }

  async run(): Promise<void> {
    const failures: unknown[] = []
    for (const step of this.steps.splice(0).reverse()) {
      try {
        await withDeadline(Promise.resolve(step()), TEARDOWN_STEP_DEADLINE_MS, 'a teardown step')
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length > 0) throw new AggregateError(failures, 'teardown failed')
  }
}

/** Runs `scenario` once, on the first call, and hands every caller the same result or the same failure. */
export function sharedRun<T>(scenario: () => Promise<T>): () => Promise<T> {
  const state: { run: Promise<T> | null } = { run: null }
  return () => {
    state.run ??= scenario()
    return state.run
  }
}

/** `action` wrapped so that only its first call runs it; later calls get the first call's promise. */
export function onlyOnce(action: () => Promise<void>): () => Promise<void> {
  const state: { run: Promise<void> | null } = { run: null }
  return () => {
    state.run ??= action()
    return state.run
  }
}

/** The job ID of an accepted submission, or a failure naming what the daemon answered. */
export function acceptedJobId(result: CallResult<{ id: string; state: string; jobs_ahead: number }>, what: string): string {
  assert.ok(
    result.status >= 200 && result.status < 300 && typeof result.body.id === 'string',
    `${what}: submit answered ${result.status} ${JSON.stringify(result.body).slice(0, 300)}`,
  )
  return result.body.id
}

/** The `end` part of an `mgen.job` end event (plan section 5). */
export interface JobEnd {
  media_ids?: string[]
  category?: string
  reason?: string
}

export function endOf(event: ReceivedEvent): JobEnd {
  return event.data.end as JobEnd
}

/** Every end event of one job in a subscriber's log. */
export function endEvents(log: EventLog, jobId: string): ReceivedEvent[] {
  return log.forJob(jobId).filter((e) => e.data.end != null)
}

/** Events about one job (`mgen.job` by `id`, `mgen.preview` by `job`) that the subscriber received after `after`. */
export function jobEventsAfter(log: EventLog, jobId: string, after: ReceivedEvent): ReceivedEvent[] {
  const start = log.events.indexOf(after)
  return log.events.slice(start + 1).filter((e) => e.data.id === jobId || e.data.job === jobId)
}

/** The job entry with ID `jobId` anywhere inside an `mgen.snapshot` payload (plan: availability, queue, live jobs). */
export function jobInSnapshot(snapshot: unknown, jobId: string): Record<string, unknown> | null {
  if (Array.isArray(snapshot)) {
    for (const item of snapshot) {
      const found = jobInSnapshot(item, jobId)
      if (found) return found
    }
    return null
  }
  if (snapshot === null || typeof snapshot !== 'object') return null
  const record = snapshot as Record<string, unknown>
  if (record.id === jobId && 'state' in record) return record
  for (const value of Object.values(record)) {
    const found = jobInSnapshot(value, jobId)
    if (found) return found
  }
  return null
}

/** The progress fields a status read and a subscriber snapshot share (MGEN-C-105: one snapshot shape). */
export const PROGRESS_FIELDS = ['id', 'state', 'stage', 'step', 'total', 'percent', 'jobs_ahead', 'preview'] as const

export function progressFields(job: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(PROGRESS_FIELDS.map((field) => [field, job[field] ?? null]))
}

/** `work`, or a failure naming `what` when it has not settled within `deadlineMs`. */
export async function withDeadline<T>(work: Promise<T>, deadlineMs: number, what: string): Promise<T> {
  const timer: { handle: NodeJS.Timeout | null } = { handle: null }
  const expired = new Promise<never>((_, reject) => {
    timer.handle = setTimeout(() => reject(new Error(`${what} did not finish within ${deadlineMs} ms`)), deadlineMs)
  })
  try {
    return await Promise.race([work, expired])
  } finally {
    if (timer.handle) clearTimeout(timer.handle)
  }
}
