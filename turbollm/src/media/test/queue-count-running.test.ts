// The queue count of a single job while it starts and while it renders (MGEN-C-021.3, MGEN-C-080.3), after the owner's
// clarify of revision 48: "a job that is starting or rendering is never counted as queued, and the badge and the
// snapshot use the same count". The real daemon with the test-backend: the backend reads stopped_startable, so the job
// waits in starting_backend until the test lets the backend's start finish; then it renders and holds before step 2.
// At each moment the test reads every place the count reaches a client: the queue snapshot route, the status read the
// header chip renders from (`queued`, `queue_length`, `running`), a new subscriber's first snapshot, and the latest
// `mgen.queue` event.
//
// Mechanism: media-jobs.ts queueSnapshot counts every live job but the runner's (`runningId`), which the runner names
// only once the backend has the job (job-runner.ts run), while the `mgen.queue` event counts jobs in state queued
// (generation-queue.ts waitingJobs). A starting job is therefore counted 1 in the snapshot and 0 in the event.
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { EventLog } from './test-support/event-log'
import { subscribed } from './test-support/jobs-daemon'
import { bootMediaDaemon, type MediaDaemon, textToImage } from './test-support/media-daemon'
import { acceptedJobId } from './test-support/progress-jobs'
import { TestBackend } from './test-support/test-backend'

/** A test-backend that must be started first; its start finishes when the test calls `finishStart`. */
class StoppedTestBackend extends TestBackend {
  private finish: (() => void) | null = null
  startCalls = 0

  constructor() {
    super()
    this.availabilityState = { state: 'stopped_startable' }
    this.sharesGpuWithChat = false
  }

  start(): Promise<boolean> {
    this.startCalls++
    return new Promise<boolean>((resolve) => {
      this.finish = () => {
        this.availabilityState = { state: 'ready' }
        resolve(true)
      }
    })
  }

  finishStart(): void {
    if (!this.finish) throw new Error('the daemon has not started the backend')
    this.finish()
  }
}

interface CountReads {
  snapshotRoute: unknown
  statusQueued: unknown
  statusQueueLength: unknown
  statusRunning: unknown
  subscriberSnapshot: unknown
  latestQueueEvent: unknown
}

async function boot(t: TestContext, backend: TestBackend): Promise<MediaDaemon> {
  const daemon = await bootMediaDaemon({ backends: { test: backend } })
  t.after(() => daemon.stop())
  return daemon
}

/** Every count of jobs waiting a client can read now. */
async function readCounts(daemon: MediaDaemon, events: EventLog): Promise<CountReads> {
  const queue = await daemon.client.queue()
  assert.equal(queue.status, 200, `queue snapshot answered ${queue.status}`)
  const status = await daemon.client.generationStatus()
  assert.equal(status.status, 200, `status read answered ${status.status}`)
  const late = daemon.subscribe()
  assert.equal(await late.opened, 200)
  const snapshot = await late.waitFor((e) => e.event === 'mgen.snapshot', 'the snapshot of a new subscriber')
  late.close()
  const queueEvents = events.named('mgen.queue')
  const body = status.body as Record<string, unknown>
  return {
    snapshotRoute: queue.body.queued,
    statusQueued: body.queued,
    statusQueueLength: body.queue_length,
    statusRunning: (body.running as { id?: unknown } | null)?.id ?? null,
    subscriberSnapshot: (snapshot.data.queue as { queued?: unknown } | undefined)?.queued,
    latestQueueEvent: queueEvents[queueEvents.length - 1]?.data.queued,
  }
}

function countsOfOneRunningJob(job: string): CountReads {
  return { snapshotRoute: 0, statusQueued: 0, statusQueueLength: 0, statusRunning: job, subscriberSnapshot: 0, latestQueueEvent: 0 }
}

test('MGEN-C-021.3 MGEN-C-080.3 (clarify rev 48) a single job is counted 0 queued while it starts and while it renders, in the snapshot, the status the chip reads and the queue event alike', async (t) => {
  const backend = new StoppedTestBackend().next({ holdBeforeStep: 1 })
  const daemon = await boot(t, backend)
  const events = await subscribed(daemon)
  const job = acceptedJobId(await daemon.client.submit(textToImage('a small red lighthouse on a cliff')), 'job')
  await events.waitFor((e) => e.event === 'mgen.job' && e.data.id === job && e.data.stage === 'starting_backend', 'the job starting the backend', 30_000)
  assert.equal(backend.startCalls, 1, 'the daemon started the backend once')

  assert.deepEqual(await readCounts(daemon, events), countsOfOneRunningJob(job), 'while the job starts the backend, nothing is queued and the job is the running one')

  backend.finishStart()
  await events.waitFor((e) => e.event === 'mgen.job' && e.data.id === job && e.data.step === 1, 'the job rendering step 1', 30_000)
  assert.deepEqual(await readCounts(daemon, events), countsOfOneRunningJob(job), 'while the job renders, nothing is queued and the job is the running one')

  backend.release(job)
  await events.waitForEnd(job, 30_000)
})
