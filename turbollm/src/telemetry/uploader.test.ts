import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { enqueue, readQueue } from './queue'
import { finalFlush, flush, type Transport } from './uploader'
import { readSentLog } from './log'
import { TELEMETRY_ENV } from './disabled'
import { TELEMETRY_SCHEMA_VERSION } from './schema'
import { tmpDir } from '../test-support/tmp'

function tempDir(): string {
  return tmpDir('turbollm-uploader-')
}

function validEvent(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 1,
    event: 'app_first_run',
    ts: '2026-07-29T12:00:00.000Z',
    machineId: '00000000-0000-0000-0000-000000000000',
    app: { version: '1.9.0', os: 'win32/x64' },
    ...over,
  }
}

/** Records what was sent instead of touching the network. */
function fakeTransport(result: 'ok' | 'fail' | 'throw' = 'ok') {
  const sent: unknown[][] = []
  const transport: Transport = async (events) => {
    sent.push(events)
    if (result === 'throw') throw new Error('network down')
    return result === 'ok'
  }
  return { transport, sent }
}

test('flush: sends queued events and clears them from the queue', async () => {
  const dir = tempDir()
  try {
    enqueue(dir, validEvent())
    enqueue(dir, validEvent({ event: 'daily_active' }))
    const { transport, sent } = fakeTransport('ok')

    await flush(dir, () => 'anon', transport)

    assert.equal(sent.length, 1, 'one batched request')
    assert.equal(sent[0].length, 2)
    assert.equal(readQueue(dir).length, 0, 'queue drained')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('flush: keeps events queued when the send fails, so nothing is lost offline', async () => {
  const dir = tempDir()
  try {
    enqueue(dir, validEvent())
    const { transport } = fakeTransport('fail')

    await flush(dir, () => 'anon', transport)

    assert.equal(readQueue(dir).length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('flush: a transport that throws is swallowed and the events survive', async () => {
  const dir = tempDir()
  try {
    enqueue(dir, validEvent())
    const { transport } = fakeTransport('throw')

    await flush(dir, () => 'anon', transport) // must not reject

    assert.equal(readQueue(dir).length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('flush: a successful send is recorded in the submission log, verbatim', async () => {
  const dir = tempDir()
  try {
    enqueue(dir, validEvent())
    const { transport } = fakeTransport('ok')

    await flush(dir, () => 'anon', transport)

    const log = readSentLog(dir)
    assert.equal(log.length, 1)
    assert.equal((log[0].event as { event: string }).event, 'app_first_run')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('flush: a FAILED send is not recorded — the log means "actually transmitted"', async () => {
  const dir = tempDir()
  try {
    enqueue(dir, validEvent())
    const { transport } = fakeTransport('fail')

    await flush(dir, () => 'anon', transport)

    assert.deepEqual(readSentLog(dir), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('flush: an empty queue makes no request at all', async () => {
  const dir = tempDir()
  try {
    const { transport, sent } = fakeTransport('ok')
    await flush(dir, () => 'anon', transport)
    assert.equal(sent.length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('flush: consent off DISCARDS anything still queued rather than sending it', async () => {
  // The realistic case: events were queued while consent was on, then the user
  // turned telemetry off. Those events must never be transmitted, and must not
  // sit on disk waiting for consent to be re-enabled either.
  const dir = tempDir()
  try {
    enqueue(dir, validEvent())
    const { transport, sent } = fakeTransport('ok')

    await flush(dir, () => 'off', transport)

    assert.equal(sent.length, 0, 'nothing sent')
    assert.equal(readQueue(dir).length, 0, 'queue purged')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('flush: lowering full → anon withdraws the full-only events queued at full', async () => {
  // Default is `full`; a user who narrows to "anonymous usage + benchmarks" must not have the
  // click stream / error fingerprints queued before the change uploaded on the next flush.
  const dir = tempDir()
  try {
    assert.ok(enqueue(dir, validEvent({ schema: TELEMETRY_SCHEMA_VERSION, event: 'ui_action', payload: { screen: 'chat', action: 'manual_compact' } })))
    assert.ok(enqueue(dir, validEvent({ schema: TELEMETRY_SCHEMA_VERSION, event: 'error', payload: { fingerprint: 'cuda_oom' } })))
    assert.ok(enqueue(dir, validEvent()))
    const { transport, sent } = fakeTransport('ok')

    await flush(dir, () => 'anon', transport)

    assert.deepEqual(sent.map((batch) => batch.map((e) => (e as { event: string }).event)), [['app_first_run']])
    assert.equal(readQueue(dir).length, 0, 'full-only events purged, not kept for a later full flush')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('flush: at full, full-only events are sent as before', async () => {
  const dir = tempDir()
  try {
    enqueue(dir, validEvent({ schema: TELEMETRY_SCHEMA_VERSION, event: 'ui_action', payload: { screen: 'chat', action: 'manual_compact' } }))
    enqueue(dir, validEvent())
    const { transport, sent } = fakeTransport('ok')

    await flush(dir, () => 'full', transport)

    assert.equal(sent[0].length, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('flush: consent unset also sends nothing — an undecided user has not opted in', async () => {
  const dir = tempDir()
  try {
    enqueue(dir, validEvent())
    const { transport, sent } = fakeTransport('ok')

    await flush(dir, () => 'unset', transport)

    assert.equal(sent.length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('flush: the --no-telemetry kill switch overrides even a granted "anon" consent', async () => {
  // Found in Opus pre-release review: flush() never checked telemetryDisabled()
  // at all — only emit.ts and consent.ts honoured it. An install started with
  // --no-telemetry but a stored consent of 'anon' would still upload anything
  // already queued (e.g. by a bench run, which ALSO never checked it).
  const dir = tempDir()
  const prev = process.env[TELEMETRY_ENV]
  process.env[TELEMETRY_ENV] = 'off'
  try {
    enqueue(dir, validEvent())
    const { transport, sent } = fakeTransport('ok')

    await flush(dir, () => 'anon', transport)

    assert.equal(sent.length, 0, 'the kill switch must stop the send outright')
  } finally {
    if (prev === undefined) delete process.env[TELEMETRY_ENV]
    else process.env[TELEMETRY_ENV] = prev
    rmSync(dir, { recursive: true, force: true })
  }
})

/** A transport whose first upload is answered only when the test says so. */
function heldTransport() {
  const sent: unknown[][] = []
  let answer: () => void = () => {}
  const held = new Promise<void>((resolve) => { answer = resolve })
  const transport: Transport = async (events) => {
    sent.push(events)
    if (sent.length === 1) await held
    return true
  }
  return { transport, sent, answer }
}

const eventNames = (uploads: unknown[][]) => uploads.map((events) => events.map((e) => (e as { event: string }).event))

/** Starts a flush whose upload the test holds, and queues a second event behind it. */
async function flushInFlight(dir: string, currentLevel: () => string) {
  const { transport, sent, answer } = heldTransport()
  enqueue(dir, validEvent())
  const running = flush(dir, currentLevel, transport)
  for (let turns = 0; sent.length === 0; turns++) {
    assert.ok(turns < 1_000, 'the first flush uploads')
    await new Promise((resolve) => setImmediate(resolve))
  }
  enqueue(dir, validEvent({ event: 'daily_active' }))
  return { transport, sent, answer, running }
}

test('flush: one started while another is uploading sends only what that one did not', async () => {
  const dir = tempDir()
  const { transport, sent, answer, running } = await flushInFlight(dir, () => 'full')

  const second = flush(dir, () => 'full', transport)
  const third = flush(dir, () => 'full', transport)
  answer()
  await Promise.all([running, second, third])

  assert.deepEqual(eventNames(sent), [['app_first_run'], ['daily_active']])
  assert.equal(readQueue(dir).length, 0)
})

test('flush: honours consent withdrawn while it waited for the one uploading', async () => {
  const dir = tempDir()
  let level = 'full'
  const { transport, sent, answer, running } = await flushInFlight(dir, () => level)

  const second = flush(dir, () => level, transport)
  level = 'off'
  answer()
  await Promise.all([running, second])

  assert.deepEqual(eventNames(sent), [['app_first_run']])
})

test('flush: never throws, even when the consent level cannot be read', async () => {
  const dir = tempDir()
  enqueue(dir, validEvent())
  const { transport, sent } = fakeTransport('ok')

  await flush(dir, () => { throw new Error('config unreadable') }, transport)

  assert.equal(sent.length, 0)
})

test('finalFlush: also sends what is queued while it waits for `after`', async () => {
  const dir = tempDir()
  const { transport, sent } = fakeTransport('ok')
  let settle: () => void = () => {}
  const after = new Promise<void>((resolve) => { settle = resolve })

  const final = finalFlush(dir, () => 'full', { after, transport })
  // Long enough for a flush that ignored `after` to have read the queue while it was still empty.
  await new Promise((resolve) => setImmediate(resolve))
  enqueue(dir, validEvent())
  settle()
  await final

  assert.deepEqual(eventNames(sent), [['app_first_run']])
})

test('finalFlush: its cap covers an upload that is never answered, whose events stay queued', async () => {
  const dir = tempDir()
  enqueue(dir, validEvent())

  await finalFlush(dir, () => 'full', { transport: () => new Promise<boolean>(() => { /* never */ }), capMs: 20 })

  assert.equal(readQueue(dir).length, 1)
})

test('finalFlush: its cap covers the wait for `after` too', async () => {
  const dir = tempDir()
  const { transport, sent } = fakeTransport('ok')
  enqueue(dir, validEvent())

  await finalFlush(dir, () => 'full', { after: new Promise<void>(() => { /* never */ }), transport, capMs: 20 })

  assert.equal(sent.length, 0)
  assert.equal(readQueue(dir).length, 1)
})

test('flush: the kill switch purges the queue too, same as consent being off', async () => {
  // The switch must not leave events sitting on disk waiting for the flag to
  // be removed later — matching the existing off/unset purge semantics exactly.
  const dir = tempDir()
  const prev = process.env[TELEMETRY_ENV]
  process.env[TELEMETRY_ENV] = 'off'
  try {
    enqueue(dir, validEvent())
    const { transport } = fakeTransport('ok')

    await flush(dir, () => 'anon', transport)

    assert.equal(readQueue(dir).length, 0)
  } finally {
    if (prev === undefined) delete process.env[TELEMETRY_ENV]
    else process.env[TELEMETRY_ENV] = prev
    rmSync(dir, { recursive: true, force: true })
  }
})
