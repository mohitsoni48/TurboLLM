// flow:tsup-wait-accepted (TSUP-C-010.1, TSUP-C-010.2, TSUP-C-010.3): the test backend's wait for accepted jobs, on
// its own with no daemon. The test hands jobs to the backend directly and drives the deadline with the runner's timer
// mock; it also tracks every timer the wait starts, so a wait that settles and leaves its timer running fails.
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { type BackendJob, TestBackend } from './test-support/test-backend'

const DEFAULT_WAIT_DEADLINE_MS = 15_000

type Outcome = { state: 'pending' } | { state: 'resolved' } | { state: 'rejected'; message: string }

/** Follows a promise's settlement without awaiting it, so the test can look at it between timer advances. */
function observe(wait: Promise<unknown>): { readonly now: Outcome } {
  const seen: { now: Outcome } = { now: { state: 'pending' } }
  wait.then(
    () => {
      seen.now = { state: 'resolved' }
    },
    (error: unknown) => {
      seen.now = { state: 'rejected', message: error instanceof Error ? error.message : String(error) }
    },
  )
  return seen
}

/** Lets every already-settled promise callback run. */
async function settled(): Promise<void> {
  for (let turn = 0; turn < 5; turn++) await Promise.resolve()
}

let jobCounter = 0

function handJob(backend: TestBackend): Promise<void> {
  jobCounter++
  const job: BackendJob = { id: `tsup-job-${jobCounter}`, mode: 'text_to_image', resolved: { prompt: 'a red fox' } }
  backend.next({ holdBeforeStep: 0 })
  return backend.accept(job, {}, null)
}

/** Enables the timer mock and counts the timers started and not yet fired or cleared. */
function mockedTimers(t: TestContext): { advance(ms: number): void; readonly running: number } {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const running = new Set<unknown>()
  const mockedSet = globalThis.setTimeout
  const mockedClear = globalThis.clearTimeout
  const tracked = ((fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    const handle: unknown = mockedSet(
      (...a: unknown[]) => {
        running.delete(handle)
        fn(...a)
      },
      ms,
      ...args,
    )
    running.add(handle)
    return handle
  }) as typeof setTimeout
  const untracked = ((handle: Parameters<typeof clearTimeout>[0]) => {
    running.delete(handle)
    mockedClear(handle)
  }) as typeof clearTimeout
  globalThis.setTimeout = tracked
  globalThis.clearTimeout = untracked
  t.after(() => {
    globalThis.setTimeout = mockedSet
    globalThis.clearTimeout = mockedClear
  })
  return {
    advance: (ms) => t.mock.timers.tick(ms),
    get running() {
      return running.size
    },
  }
}

test('TSUP-C-010.1 waitForAccepted(2) resolves once the second job is accepted and not before', async (t) => {
  const timers = mockedTimers(t)
  const backend = new TestBackend()
  const wait = observe(backend.waitForAccepted(2))
  await handJob(backend)
  await settled()
  assert.deepEqual(wait.now, { state: 'pending' }, 'one accepted job does not satisfy a wait for two')
  await handJob(backend)
  await settled()
  assert.deepEqual(wait.now, { state: 'resolved' })
  assert.equal(timers.running, 0, 'the settled wait leaves no timer running')
})

test('TSUP-C-010.1 a wait already met resolves at once', async (t) => {
  const timers = mockedTimers(t)
  const backend = new TestBackend()
  await handJob(backend)
  const wait = observe(backend.waitForAccepted(1))
  await settled()
  assert.deepEqual(wait.now, { state: 'resolved' })
  assert.equal(timers.running, 0, 'the settled wait leaves no timer running')
})

test('TSUP-C-010.1 concurrent waits for one and for three resolve independently', async (t) => {
  const timers = mockedTimers(t)
  const backend = new TestBackend()
  const forOne = observe(backend.waitForAccepted(1))
  const forThree = observe(backend.waitForAccepted(3))
  await handJob(backend)
  await settled()
  assert.deepEqual([forOne.now, forThree.now], [{ state: 'resolved' }, { state: 'pending' }])
  await handJob(backend)
  await handJob(backend)
  await settled()
  assert.deepEqual(forThree.now, { state: 'resolved' })
  assert.equal(timers.running, 0, 'both settled waits leave no timer running')
})

test('TSUP-C-010.2 waitForAccepted(2, 500) with one job is pending at 499 ms and rejects at 500 ms naming the test backend and 1 of 2', async (t) => {
  const timers = mockedTimers(t)
  const backend = new TestBackend()
  const wait = observe(backend.waitForAccepted(2, 500))
  await handJob(backend)
  timers.advance(499)
  await settled()
  assert.deepEqual(wait.now, { state: 'pending' }, 'still pending one millisecond before the deadline')
  timers.advance(1)
  await settled()
  assert.equal(wait.now.state, 'rejected', 'rejected at the deadline')
  const message = wait.now.state === 'rejected' ? wait.now.message : ''
  assert.match(message, /test-backend/)
  assert.match(message, /\b1 of 2\b/)
  assert.equal(timers.running, 0, 'the rejected wait leaves no timer running')
})

test('TSUP-C-010.2 a wait that timed out no longer resolves when the job arrives later', async (t) => {
  const timers = mockedTimers(t)
  const backend = new TestBackend()
  const wait = observe(backend.waitForAccepted(1, 500))
  timers.advance(500)
  await settled()
  assert.equal(wait.now.state, 'rejected')
  await handJob(backend)
  await settled()
  assert.equal(wait.now.state, 'rejected', 'the waiter was removed at its deadline')
  assert.equal(timers.running, 0)
})

test('TSUP-C-010.3 with no deadline passed the wait is pending one millisecond before the default deadline and rejects at it with 0 of 1', async (t) => {
  const timers = mockedTimers(t)
  const backend = new TestBackend()
  const wait = observe(backend.waitForAccepted(1))
  timers.advance(DEFAULT_WAIT_DEADLINE_MS - 1)
  await settled()
  assert.deepEqual(wait.now, { state: 'pending' })
  timers.advance(1)
  await settled()
  assert.equal(wait.now.state, 'rejected')
  const message = wait.now.state === 'rejected' ? wait.now.message : ''
  assert.match(message, /test-backend/)
  assert.match(message, /\b0 of 1\b/)
  assert.equal(timers.running, 0)
})

test('TSUP-C-010.3 a passed deadline overrides the default', async (t) => {
  const timers = mockedTimers(t)
  const backend = new TestBackend()
  const longer = observe(backend.waitForAccepted(1, DEFAULT_WAIT_DEADLINE_MS + 5_000))
  timers.advance(DEFAULT_WAIT_DEADLINE_MS)
  await settled()
  assert.deepEqual(longer.now, { state: 'pending' }, 'a longer deadline outlives the default')
  timers.advance(5_000)
  await settled()
  assert.equal(longer.now.state, 'rejected')
  assert.equal(timers.running, 0)
})
