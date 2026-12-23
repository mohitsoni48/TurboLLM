// The one daemon log capture (test-support TSUP-C-034.1 to TSUP-C-034.5; seam plan section 4.7): flow:tsup-log-capture
// with the tsup_log_capture vectors. Below the capture, each output stream's write is replaced by a recorder that keeps
// every chunk that reaches it and prints nothing, so what the capture passes through is seen byte for byte; the
// recorder is this check's own instrument and is put back in `finally`. Step 4 runs one test-backend job.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { captureDaemonLog, type LogCapture } from './test-support/jobs-capture'
import { bootMediaDaemon, textToImage } from './test-support/media-daemon'
import { TestBackend } from './test-support/test-backend'

type StreamName = 'stdout' | 'stderr'
type ConsoleMethod = 'log' | 'info' | 'debug' | 'warn' | 'error'
const CONSOLE_METHODS: readonly ConsoleMethod[] = ['log', 'info', 'debug', 'warn', 'error']
const STREAMS: readonly StreamName[] = ['stdout', 'stderr']

type LoggedWrite = { via: 'console'; method: ConsoleMethod; args: (string | number)[] } | { via: 'stream'; stream: StreamName; chunk: string }

interface LogCase {
  id: string
  note: string
  input: { writes: LoggedWrite[] }
  expect: { entries: { stream: StreamName; text: string }[]; passed_through: { stream: StreamName; chunk: string }[] }
}

const VECTORS = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../specs/test-support/validation/vectors/tsup_log_capture.json', import.meta.url)), 'utf8')) as {
  cases: LogCase[]
}

/** lc-006 and lc-007 name no criterion: a console line and a direct write in order, and no write at all. */
function criteriaOf(vector: LogCase): string {
  const named = vector.note.match(/TSUP-C-\d{3}\.\d+/g)
  return named ? [...new Set(named)].join(' ') : 'TSUP-C-034.1 TSUP-C-034.2'
}

/** The output each stream's write reaches, standing in for the terminal. */
class OutputRecorder {
  readonly chunks: { stream: StreamName; chunk: string }[] = []
  private readonly before = new Map(STREAMS.map((name) => [name, process[name].write]))

  constructor() {
    for (const name of STREAMS) {
      process[name].write = ((chunk: string | Uint8Array) => {
        this.chunks.push({ stream: name, chunk: typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8') })
        return true
      }) as typeof process.stdout.write
    }
  }

  restore(): void {
    for (const name of STREAMS) process[name].write = this.before.get(name) as typeof process.stdout.write
  }
}

function write(logged: LoggedWrite): void {
  if (logged.via === 'console') console[logged.method](...logged.args)
  else process[logged.stream].write(logged.chunk)
}

/** Captures while `writes` are made, each with the time just before and just after it. */
function capturedWrites(writes: readonly LoggedWrite[]): { capture: LogCapture; recorder: OutputRecorder; times: { before: number; after: number }[] } {
  const recorder = new OutputRecorder()
  const times: { before: number; after: number }[] = []
  try {
    const capture = captureDaemonLog()
    try {
      for (const logged of writes) {
        const before = Date.now()
        write(logged)
        times.push({ before, after: Date.now() })
      }
    } finally {
      capture.restore()
    }
    return { capture, recorder, times }
  } finally {
    recorder.restore()
  }
}

for (const vector of VECTORS.cases) {
  test(`${criteriaOf(vector)} flow:tsup-log-capture ${vector.id} ${vector.note}: exactly one entry per console call and per direct write`, () => {
    const { capture } = capturedWrites(vector.input.writes)
    assert.deepEqual(capture.lines, vector.expect.entries.map((entry) => entry.text), 'one line per write, its text without the line end')
    assert.deepEqual(
      capture.entries.map(({ stream, text }) => ({ stream, text })),
      vector.expect.entries,
    )
  })
}

test('TSUP-C-034.3 flow:tsup-log-capture each entry carries the time of its write, between the times noted just before and just after it', () => {
  const writes = VECTORS.cases.flatMap((vector) => vector.input.writes)
  const { capture, times } = capturedWrites(writes)
  assert.equal(capture.entries.length, writes.length, 'one entry per write')
  capture.entries.forEach((entry, index) => {
    const { before, after } = times[index]
    assert.ok(Number.isFinite(entry.at) && before <= entry.at && entry.at <= after, `entry ${index} (${entry.text}) at ${entry.at}, written between ${before} and ${after}`)
  })
})

test('TSUP-C-034.4 flow:tsup-log-capture every captured write reaches its output unchanged, in order, as the entry it was captured as', () => {
  for (const vector of VECTORS.cases) {
    const { capture, recorder } = capturedWrites(vector.input.writes)
    assert.deepEqual(recorder.chunks, vector.expect.passed_through, `${vector.id}: the chunks the output received`)
    assert.deepEqual(
      capture.entries.map(({ stream, text }) => ({ stream, text })),
      recorder.chunks.map(({ stream, chunk }) => ({ stream, text: chunk.replace(/\n$/, '') })),
      `${vector.id}: each entry is the chunk that reached its stream`,
    )
  }
})

test('TSUP-C-034.5 flow:tsup-log-capture after restore every console method and stream write is the very function present before, and a later call adds no entry', () => {
  const recorder = new OutputRecorder()
  try {
    const consoleBefore = CONSOLE_METHODS.map((method) => console[method])
    const writesBefore = STREAMS.map((name) => process[name].write)
    const capture = captureDaemonLog()
    console.log('[media] captured')
    capture.restore()
    const entriesAtRestore = capture.entries.length

    assert.deepEqual(
      CONSOLE_METHODS.map((method, index) => [method, console[method] === consoleBefore[index]]),
      CONSOLE_METHODS.map((method) => [method, true]),
    )
    assert.deepEqual(
      STREAMS.map((name, index) => [name, process[name].write === writesBefore[index]]),
      STREAMS.map((name) => [name, true]),
    )
    console.log('[media] after restore')
    assert.equal(capture.entries.length, entriesAtRestore, 'the call after restore adds no entry')
    assert.equal(recorder.chunks.at(-1)?.chunk, '[media] after restore\n', 'control: the call after restore reached the output')
  } finally {
    recorder.restore()
  }
})

test('TSUP-C-034.1 flow:tsup-log-capture step 4: a test-backend job’s summary line is exactly one entry', async (t) => {
  const daemon = await bootMediaDaemon({ backends: { test: new TestBackend() } })
  t.after(() => daemon.stop())
  const events = daemon.subscribe()
  await events.opened
  const capture = captureDaemonLog()
  let jobId = ''
  try {
    const submitted = await daemon.client.submit(textToImage('a logged fox'))
    assert.equal(submitted.status < 300, true, `the submission answered ${submitted.status}`)
    jobId = submitted.body.id
    await events.waitForEnd(jobId)
  } finally {
    capture.restore()
  }
  const summary = `[media] job ${jobId} done`
  assert.equal(capture.lines.filter((line) => line.includes(summary)).length, 1, `one captured line for "${summary}"`)
  const entries = capture.entries.filter((entry) => entry.text.includes(summary))
  assert.deepEqual(
    entries.map(({ stream }) => stream),
    ['stdout'],
    'one entry, from the console’s stdout',
  )
})
