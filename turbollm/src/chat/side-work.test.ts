// The side-work queue (ADR-501 d6, arch §11.7 C1, OR-11, OR-12): a chat's auto-title and auto-memory calls wait while
// the chat is in a voice run, so they do not evict the voice prefix from the engine's only slot.
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { SideWorkQueue, VOICE_QUIET_MS, type SideWork } from './side-work.js'

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

interface Recorder {
  queue: SideWorkQueue
  events: string[]
  work: (convId: string, name: string, voice: boolean, delayMs?: number) => SideWork
}

function recorder(t: TestContext): Recorder {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const events: string[] = []
  const queue = new SideWorkQueue({
    onStart: (convId) => events.push(`start ${convId}`),
    onSettled: (convId) => events.push(`settled ${convId}`),
  })
  const work = (convId: string, name: string, voice: boolean, delayMs = 1_000): SideWork => ({
    convId, delayMs, voice, run: async () => { events.push(`run ${name}`) },
  })
  return { queue, events, work }
}

test('the quiet window is 90 s', () => {
  assert.equal(VOICE_QUIET_MS, 90_000)
})

test('a typed reply\'s side work runs after its delay, as today', async (t) => {
  const { queue, events, work } = recorder(t)
  queue.add(work('c1', 'title', false, 1_000))
  t.mock.timers.tick(999)
  await flush()
  assert.deepEqual(events, [])
  t.mock.timers.tick(1)
  await flush()
  assert.deepEqual(events, ['start c1', 'run title', 'settled c1'])
})

test('a voice reply\'s side work is held past its delay and runs 90 s after it was added (OR-11)', async (t) => {
  const { queue, events, work } = recorder(t)
  queue.add(work('c1', 'title', true, 1_000))
  t.mock.timers.tick(VOICE_QUIET_MS - 1)
  await flush()
  assert.deepEqual(events, [])
  t.mock.timers.tick(1)
  await flush()
  assert.deepEqual(events, ['start c1', 'run title', 'settled c1'])
})

test('each later voice turn of the chat moves the held work to 90 s after that turn', async (t) => {
  const { queue, events, work } = recorder(t)
  queue.add(work('c1', 'title', true))
  t.mock.timers.tick(60_000)
  queue.noteVoiceTurn('c1')
  t.mock.timers.tick(60_000)
  queue.noteVoiceTurn('c1')
  t.mock.timers.tick(VOICE_QUIET_MS - 1)
  await flush()
  assert.deepEqual(events, [])
  t.mock.timers.tick(1)
  await flush()
  assert.deepEqual(events, ['start c1', 'run title', 'settled c1'])
})

test('another chat\'s voice turn does not move this chat\'s held work', async (t) => {
  const { queue, events, work } = recorder(t)
  queue.add(work('c1', 'title', true))
  t.mock.timers.tick(60_000)
  queue.noteVoiceTurn('c2')
  t.mock.timers.tick(30_000)
  await flush()
  assert.deepEqual(events, ['start c1', 'run title', 'settled c1'])
})

test('two held calls run in order, the second only after the first has settled', async (t) => {
  const { queue, events } = recorder(t)
  let finishTitle = () => {}
  queue.add({ convId: 'c1', delayMs: 1_000, voice: true, run: () => new Promise<void>((resolve) => {
    events.push('run title')
    finishTitle = resolve
  }) })
  queue.add({ convId: 'c1', delayMs: 1_500, voice: true, run: async () => { events.push('run memory') } })
  t.mock.timers.tick(VOICE_QUIET_MS)
  await flush()
  assert.deepEqual(events, ['start c1', 'run title'])
  finishTitle()
  await flush()
  await flush()
  assert.deepEqual(events, ['start c1', 'run title', 'settled c1', 'start c1', 'run memory', 'settled c1'])
})

test('a call that rejects still settles once, and the next held call still runs', async (t) => {
  const { queue, events, work } = recorder(t)
  queue.add({ convId: 'c1', delayMs: 1_000, voice: true, run: async () => { throw new Error('engine gone') } })
  queue.add(work('c1', 'memory', true))
  t.mock.timers.tick(VOICE_QUIET_MS)
  await flush()
  await flush()
  assert.deepEqual(events, ['start c1', 'settled c1', 'start c1', 'run memory', 'settled c1'])
})

test('a typed reply\'s side work rejecting settles once too', async (t) => {
  const { queue, events } = recorder(t)
  queue.add({ convId: 'c1', delayMs: 1_000, voice: false, run: async () => { throw new Error('engine gone') } })
  t.mock.timers.tick(1_000)
  await flush()
  assert.deepEqual(events, ['start c1', 'settled c1'])
})

test('a typed turn in the window runs its own side work at its delay and leaves the held work held', async (t) => {
  const { queue, events, work } = recorder(t)
  queue.add(work('c1', 'voice title', true))
  t.mock.timers.tick(10_000)
  queue.add(work('c1', 'typed memory', false, 1_500))
  t.mock.timers.tick(1_500)
  await flush()
  assert.deepEqual(events, ['start c1', 'run typed memory', 'settled c1'])
  t.mock.timers.tick(VOICE_QUIET_MS - 11_500)
  await flush()
  assert.deepEqual(events.slice(3), ['start c1', 'run voice title', 'settled c1'])
})

test('a voice turn while held work is running holds the rest for another 90 s', async (t) => {
  const { queue, events, work } = recorder(t)
  let finishTitle = () => {}
  queue.add({ convId: 'c1', delayMs: 1_000, voice: true, run: () => new Promise<void>((resolve) => {
    events.push('run title')
    finishTitle = resolve
  }) })
  queue.add(work('c1', 'memory', true))
  t.mock.timers.tick(VOICE_QUIET_MS)
  await flush()
  queue.noteVoiceTurn('c1')
  finishTitle()
  await flush()
  await flush()
  assert.deepEqual(events, ['start c1', 'run title', 'settled c1'])
  t.mock.timers.tick(VOICE_QUIET_MS)
  await flush()
  assert.deepEqual(events.slice(3), ['start c1', 'run memory', 'settled c1'])
})

test('dispose drops held and pending work: nothing runs afterwards', async (t) => {
  const { queue, events, work } = recorder(t)
  queue.add(work('c1', 'voice title', true))
  queue.add(work('c2', 'typed title', false))
  queue.dispose()
  t.mock.timers.tick(VOICE_QUIET_MS * 2)
  await flush()
  assert.deepEqual(events, [])
})

test('work added after dispose never runs', async (t) => {
  const { queue, events, work } = recorder(t)
  queue.dispose()
  queue.add(work('c1', 'voice title', true))
  queue.add(work('c1', 'typed title', false))
  t.mock.timers.tick(VOICE_QUIET_MS)
  await flush()
  assert.deepEqual(events, [])
})

test('onStart and onSettled are told whether the call was held voice work', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const seen: string[] = []
  const queue = new SideWorkQueue({
    onStart: (convId, voice) => seen.push(`start ${convId} ${voice}`),
    onSettled: (convId, voice) => seen.push(`settled ${convId} ${voice}`),
  })
  queue.add({ convId: 'c1', delayMs: 1_000, voice: false, run: async () => {} })
  queue.add({ convId: 'c1', delayMs: 1_000, voice: true, run: async () => {} })
  t.mock.timers.tick(1_000)
  await flush()
  t.mock.timers.tick(VOICE_QUIET_MS)
  await flush()
  assert.deepEqual(seen, ['start c1 false', 'settled c1 false', 'start c1 true', 'settled c1 true'])
})
