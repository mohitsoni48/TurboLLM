// vector:mgap_reattach through the planned pure seams `media/api/domain/reattach.ts` ReattachBook and
// `domain/fingerprint.ts` requestFingerprint (plan section 2). The driver plays the image request service around the
// book: it opens each request, closes it on a disconnect, marks it answered when its job ends, reports each end, and
// stands in for the parent's request-key index (`GenerationQueue.jobForKey`), since the book attaches by fingerprint
// only. The grace timer runs on fake timers, so a period passes without waiting.
import assert from 'node:assert/strict'
import test from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { seamClass } from '../../test/test-support/vector-cases'
import { loadApiVectors, MGAP_VALUES, vectorTestName } from './test-support/jobs-api'

type ReattachEvent =
  | { at: number; op: 'request'; req: string; caller: string; fields: string; key?: string }
  | { at: number; op: 'disconnect'; req: string }
  | { at: number; op: 'end'; job_of: string; state: string }

interface ReattachExpect {
  requests: Record<string, { job: string; new_job: boolean; answer: string | null }>
  jobs: Record<string, { end: string | null; cancelled_by_grace: boolean }>
}

interface GraceTimers {
  set(fn: () => void, ms: number): unknown
  clear(handle: unknown): void
}

interface ReattachBookLike {
  open(requestId: string, request: { caller: string; fingerprint: string; key?: string }, jobOf: () => string): { job: string; newJob: boolean }
  close(requestId: string): void
  answered(requestId: string): void
  ended(jobId: string, state: string): void
  awaitingReattach(jobId: string): boolean
}

type ReattachBookClass = new (deps: { graceMs: number; timers: GraceTimers; cancel(jobId: string): void }) => ReattachBookLike
type RequestFingerprint = (endpoint: string, callerIdentity: string, fields: Record<string, unknown>, imageDigest: string | null) => string

const BOOK_SEAM = 'media/api/domain/reattach.ts'
const FINGERPRINT_SEAM = 'media/api/domain/fingerprint.ts'
const GRACE_MS = MGAP_VALUES.disconnectGraceS * 1000

/** Timers that fire only when the driver moves time on. */
class FakeTimers implements GraceTimers {
  private now = 0
  private nextId = 1
  private readonly due = new Map<number, { at: number; fn: () => void }>()

  set(fn: () => void, ms: number): number {
    const id = this.nextId++
    this.due.set(id, { at: this.now + ms, fn })
    return id
  }

  clear(handle: unknown): void {
    this.due.delete(handle as number)
  }

  advanceTo(at: number): void {
    for (;;) {
      const next = [...this.due.entries()].filter(([, timer]) => timer.at <= at).sort((a, b) => a[1].at - b[1].at)[0]
      if (!next) break
      this.due.delete(next[0])
      this.now = next[1].at
      next[1].fn()
    }
    this.now = Math.max(this.now, at)
  }
}

interface DrivenJob {
  end: string | null
  cancelledByGrace: boolean
  open: Set<string>
}

/** Runs one scenario through the book and answers what the vector compares, plus the book's cancel calls. */
async function drive(events: ReattachEvent[]) {
  const Book = await seamClass<ReattachBookClass>(BOOK_SEAM, 'ReattachBook', 'MGAP-C-104')
  const requestFingerprint = await seamFunction<RequestFingerprint>(FINGERPRINT_SEAM, 'requestFingerprint', 'MGAP-C-109')
  const timers = new FakeTimers()
  const cancelCalls: string[] = []
  const book = new Book({ graceMs: GRACE_MS, timers, cancel: (jobId) => cancelCalls.push(jobId) })
  const jobs = new Map<string, DrivenJob>()
  const jobByKey = new Map<string, string>()
  const jobOfRequest = new Map<string, string>()
  const requests: ReattachExpect['requests'] = {}
  let handledCancels = 0

  const endJob = (jobId: string, state: string, byGrace: boolean) => {
    const job = jobs.get(jobId)
    if (!job || job.end !== null) return
    job.end = state
    job.cancelledByGrace = byGrace
    for (const req of job.open) {
      requests[req].answer = state === 'done' ? 'images' : `error:${state}`
      book.answered(req)
    }
    job.open.clear()
    book.ended(jobId, state)
  }
  const moveTo = (seconds: number) => {
    timers.advanceTo(seconds * 1000)
    for (; handledCancels < cancelCalls.length; handledCancels++) endJob(cancelCalls[handledCancels], 'cancelled', true)
  }

  for (const event of events) {
    moveTo(event.at)
    if (event.op === 'request') {
      let created = false
      const jobOf = () => {
        const keyed = event.key === undefined ? undefined : jobByKey.get(`${event.caller}|${event.key}`)
        if (keyed) return keyed
        created = true
        const jobId = `j${jobs.size + 1}`
        jobs.set(jobId, { end: null, cancelledByGrace: false, open: new Set() })
        if (event.key !== undefined) jobByKey.set(`${event.caller}|${event.key}`, jobId)
        return jobId
      }
      const fingerprint = requestFingerprint('images.generations', event.caller, { prompt: event.fields }, null)
      const opened = book.open(event.req, { caller: event.caller, fingerprint, ...(event.key === undefined ? {} : { key: event.key }) }, jobOf)
      if (event.key === undefined) assert.equal(opened.newJob, created, `${event.req}: newJob is true exactly when the book asked for a new job`)
      const job = jobs.get(opened.job)
      assert.ok(job, `${event.req}: the book answered job ${opened.job}, which jobOf never made`)
      jobOfRequest.set(event.req, opened.job)
      requests[event.req] = { job: opened.job, new_job: created, answer: null }
      if (job.end !== null) {
        requests[event.req].answer = job.end === 'done' ? 'images' : `error:${job.end}`
        book.answered(event.req)
      } else job.open.add(event.req)
    } else if (event.op === 'disconnect') {
      const jobId = jobOfRequest.get(event.req) as string
      const job = jobs.get(jobId) as DrivenJob
      job.open.delete(event.req)
      book.close(event.req)
      const awaiting = job.open.size === 0 && job.end === null
      assert.equal(book.awaitingReattach(jobId), awaiting, `${event.req} closed at ${event.at} s: ${jobId} ${awaiting ? 'awaits' : 'does not await'} reattach`)
    } else {
      endJob(jobOfRequest.get(event.job_of) as string, event.state, false)
    }
  }
  moveTo(Number.MAX_SAFE_INTEGER / 1000)
  const jobsOut = Object.fromEntries([...jobs.entries()].map(([id, job]) => [id, { end: job.end, cancelled_by_grace: job.cancelledByGrace }]))
  return { requests, jobs: jobsOut, cancelCalls }
}

const vectors = loadApiVectors<{ events: ReattachEvent[] }, ReattachExpect>('mgap_reattach')

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry, 'MGAP-C-109'), async () => {
    const outcome = await drive(entry.input.events)
    assert.deepEqual(outcome.requests, entry.expect.requests, 'each request: its job, whether it made one, and its answer')
    assert.deepEqual(outcome.jobs, entry.expect.jobs, 'each job: how it ended and whether its grace period cancelled it')
    const graceCancelled = Object.entries(entry.expect.jobs).filter(([, job]) => job.cancelled_by_grace).map(([id]) => id)
    assert.deepEqual(outcome.cancelCalls, graceCancelled, 'the book cancels exactly the jobs whose period ended with nobody attached, once each')
  })
}

test('MGAP-C-109 requestFingerprint keeps an absent field distinct from any value and covers the caller, the endpoint and the image', async () => {
  const requestFingerprint = await seamFunction<RequestFingerprint>(FINGERPRINT_SEAM, 'requestFingerprint', 'MGAP-C-109')
  const base = { prompt: 'a red fox', size: '768x512', seed: 7 }
  const of = (fields: Record<string, unknown>, caller = 'remote-A', endpoint = 'images.generations', digest: string | null = null) =>
    requestFingerprint(endpoint, caller, fields, digest)
  assert.equal(of(base), of({ seed: 7, size: '768x512', prompt: 'a red fox' }), 'the same fields in another order are identical')
  assert.notEqual(of(base), of(base, 'remote-B'), 'another caller is another request')
  assert.notEqual(of(base), of(base, 'remote-A', 'images.edits'), 'another endpoint is another request')
  assert.notEqual(of(base), of({ ...base, seed: 8 }), 'another seed is another request')
  for (const value of [null, '', 0, 'null', 'undefined']) {
    assert.notEqual(of({ prompt: 'a red fox' }), of({ prompt: 'a red fox', negative_prompt: value }), `absent negative_prompt differs from ${JSON.stringify(value)}`)
  }
  assert.notEqual(of({ prompt: 'a red fox' }), of({ prompt: 'a red fox', n: 1 }), 'n is covered, and absent differs from 1')
  assert.notEqual(of(base, 'remote-A', 'images.edits', 'sha-1'), of(base, 'remote-A', 'images.edits', 'sha-2'), 'another uploaded image is another request')
  assert.notEqual(of(base, 'remote-A', 'images.edits', null), of(base, 'remote-A', 'images.edits', 'sha-1'), 'no image differs from an image')
  assert.equal(of(base), of({ ...base, response_format: 'url', quality: 'hd' }), 'fields that never reach the job do not change it (MGAP-C-031.10)')
})
