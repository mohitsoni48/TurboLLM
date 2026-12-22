// checks.md inspect:mgap-log-privacy and contract:mgap-request-summary-line on the api-daemon: the request log of a
// media request holds no media bytes or base64, holds the prompt only while "Log prompts and responses"
// (`requestLog.captureBodies`) is on, and every request writes one summary line with endpoint, status, code, job ID,
// caller kind and duration (MGAP-C-090.1, .2, MGAP-C-091.1, .2, MGAP-C-111). Entries carry source `openai` (SF-66, owner
// decision: recommended option). The daemon logs through the console, which the test records.
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import type { RequestLogEntry } from '../../../observability/request-log'
import { fixtureBytes } from '../../test/test-support/vectors'
import { type ApiWorld, bootApiWorld, HELD, turbollmOf } from './test-support/jobs-api'

const GENERATIONS = '/v1/images/generations'
const EDITS = '/v1/images/edits'
const QUEUE_MAX_JOBS = 50

type ConsoleMethod = 'log' | 'info' | 'warn' | 'error' | 'debug'

/** Every console line the daemon writes during the test, one entry per call. */
function captureConsole(t: TestContext): string[] {
  const lines: string[] = []
  for (const name of ['log', 'info', 'warn', 'error', 'debug'] as ConsoleMethod[]) {
    const write = console[name]
    t.mock.method(console, name, (...args: unknown[]) => {
      lines.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '))
      write.apply(console, args)
    })
  }
  return lines
}

async function loggingWorld(t: TestContext, captureBodies: boolean): Promise<ApiWorld> {
  return bootApiWorld(t, {
    configure: (c) => {
      c.requestLog.enabled = true
      c.requestLog.captureBodies = captureBodies
    },
  })
}

function entries(world: ApiWorld): RequestLogEntry[] {
  const log = world.daemon.deps.requestLog
  assert.ok(log, 'the daemon has its request log')
  return log.list({ bodies: true })
}

/** Everything any log holds, as one text to search. */
function everyLog(world: ApiWorld, consoleLines: string[]): string {
  return [...entries(world).map((entry) => JSON.stringify(entry)), ...consoleLines].join('\n')
}

test('MGAP-C-090.1 with Log prompts and responses on, an edit entry holds its prompt and byte sizes, and no log holds image bytes or base64', async (t) => {
  const lines = captureConsole(t)
  const world = await loggingWorld(t, true)
  const png = fixtureBytes('input-4x4.png')
  const edit = await (await world.loopback.multipart(EDITS, { prompt: 'MGAP-LOG-CANARY-5d1e' }, [{ field: 'image', bytes: png, filename: 'input-4x4.png' }])).answer
  const editOutput = Buffer.from(String((edit.body.data as { b64_json?: string }[] | undefined)?.[0]?.b64_json ?? ''), 'base64')
  turbollmOf(edit)
  const generation = await world.loopback.json('POST', GENERATIONS, { prompt: 'a red fox', response_format: 'b64_json' }).answer
  const generated = (generation.body.data as { b64_json: string }[])[0].b64_json
  turbollmOf(generation)

  const editEntry = entries(world).find((entry) => entry.bodies?.request.includes('MGAP-LOG-CANARY-5d1e'))
  assert.ok(editEntry, 'the edit entry holds its prompt (the search can find a prompt)')
  assert.ok(editEntry.bodies?.request.includes(String(png.length)), 'the file part is replaced by its byte size')
  const generationEntry = entries(world).find((entry) => entry.bodies?.response.includes(String(fixtureBytes('output-with-metadata.png').length)))
  assert.ok(generationEntry, 'the b64_json value is replaced by its byte size')
  const logs = everyLog(world, lines)
  for (const [what, needle] of [
    ['the base64 of input-4x4.png', png.toString('base64')],
    ['the raw bytes of input-4x4.png', png.toString('latin1')],
    ['the base64 of the edit output', editOutput.toString('base64')],
    ['the base64 of the generated image', generated],
    ['the raw bytes of the output', fixtureBytes('output-with-metadata.png').toString('latin1')],
  ] as const) {
    assert.ok(needle.length > 0 && !logs.includes(needle), `no log holds ${what}`)
  }
})

test('MGAP-C-090.2 with Log prompts and responses off, no log of an image request holds its prompt', async (t) => {
  const lines = captureConsole(t)
  const world = await loggingWorld(t, false)
  const answer = await world.loopback.json('POST', GENERATIONS, { prompt: 'MGAP-LOG-CANARY-8b70', negative_prompt: 'MGAP-LOG-CANARY-NEG-8b70' }).answer
  turbollmOf(answer)
  assert.ok(entries(world).length > 0, 'the request was logged')
  const logs = everyLog(world, lines)
  assert.ok(!logs.includes('MGAP-LOG-CANARY-8b70'), 'no log holds the prompt')
  assert.ok(!logs.includes('MGAP-LOG-CANARY-NEG-8b70'), 'no log holds the negative prompt')
})

test('MGAP-C-091.1 a 429 image request writes one summary line with the endpoint, 429, queue_full and the caller kind', async (t) => {
  const lines = captureConsole(t)
  const world = await loggingWorld(t, false)
  for (let index = 0; index < QUEUE_MAX_JOBS; index++) {
    world.backend.next(HELD)
    const job = await world.daemon.client.submit({ mode: 'text_to_image', prompt: `fill ${index}`, origin: { kind: 'chat', conversation: 'c', message: `m${index}` } })
    assert.ok(job.status < 300, `filling job ${index} answered ${job.status}`)
  }
  const remote = world.remote(['media:generate'])
  const from = lines.length
  const full = await remote.client.json('POST', GENERATIONS, { prompt: 'fox' }).answer
  assert.equal(full.status, 429, `the request answered ${full.status} ${full.text.slice(0, 300)}`)
  const summary = lines.slice(from).filter((line) => line.includes(GENERATIONS))
  assert.equal(summary.length, 1, `exactly one summary line: ${JSON.stringify(summary)}`)
  for (const part of ['POST', '429', 'queue_full', 'remote']) assert.ok(summary[0].includes(part), `the line names ${part}: ${summary[0]}`)
})

test('MGAP-C-091.2 MGAP-C-111 a done image request writes one summary line with its job ID, loopback and its duration, and one request-log entry of source openai', async (t) => {
  const lines = captureConsole(t)
  const world = await loggingWorld(t, false)
  const from = lines.length
  const started = performance.now()
  const done = await world.loopback.json('POST', GENERATIONS, { prompt: 'fox' }).answer
  const clientMs = performance.now() - started
  const jobId = turbollmOf(done).job_id
  const summary = lines.slice(from).filter((line) => line.includes(GENERATIONS))
  assert.equal(summary.length, 1, `exactly one summary line: ${JSON.stringify(summary)}`)
  assert.ok(summary[0].includes(jobId), `the line names the job: ${summary[0]}`)
  assert.ok(summary[0].includes('loopback'), `the line names the caller kind: ${summary[0]}`)
  const duration = Number(/(\d+(?:\.\d+)?)\s?ms\b/.exec(summary[0])?.[1])
  assert.ok(Number.isFinite(duration) && Math.abs(duration - clientMs) <= 100, `the duration ${duration} ms is within 100 ms of the client's ${Math.round(clientMs)} ms`)
  const logged = entries(world)
  assert.equal(logged.length, 1, 'one request-log entry')
  assert.deepEqual({ source: logged[0].source, status: logged[0].status }, { source: 'openai', status: 200 })
})
