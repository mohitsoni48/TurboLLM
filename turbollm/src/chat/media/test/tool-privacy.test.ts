// inspect:mgch-log-privacy (MGCH-C-003.7) and inspect:mgch-telemetry-payloads (MGCH-C-020.4): the daemon log lines and
// the telemetry payloads written during a tool generation and a forced one. The log probe records every console line
// the daemon process writes (the daemon and the parent's job log write through console); the telemetry capture records
// every event handed to the telemetry emitter with consent on, plus every file the telemetry folder holds afterwards.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { format } from 'node:util'
import { Emitter } from '../../../telemetry/emit'
import { ChatMediaRig } from './test-support/chat-media-rig'
import type { ChatTurn } from './test-support/chat-turn'
import { GENERATE_IMAGE, partJob, sendToolTurn } from './test-support/tool-flow'

const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug'] as const

/** Records every console line from now until the test ends (the log probe). */
function captureLog(t: TestContext): string[] {
  const lines: string[] = []
  for (const method of CONSOLE_METHODS) t.mock.method(console, method, (...args: unknown[]) => lines.push(format(...args)))
  return lines
}

/** Runs one forced send to its job's end and returns the job ID. */
async function forcedToDone(rig: ChatMediaRig, convId: string, content: string, criterion: string): Promise<{ jobId: string; turn: ChatTurn }> {
  const turn = rig.send(convId, { content })
  const jobId = await partJob(turn, criterion)
  const end = await rig.ended(jobId)
  assert.equal(end.data.state, 'done', `${criterion}: precondition, the forced job ends done`)
  await turn.finished()
  return { jobId, turn }
}

/** Runs one generate_image tool turn to its job's end and returns the job ID. */
async function toolCallToDone(rig: ChatMediaRig, convId: string, args: Record<string, unknown>, callId: string, criterion: string): Promise<string> {
  const turn = sendToolTurn(rig, convId, 'draw it', { call: GENERATE_IMAGE, args, id: callId })
  const jobId = await partJob(turn, criterion)
  const end = await rig.ended(jobId)
  assert.equal(end.data.state, 'done', `${criterion}: precondition, the tool job ends done`)
  await turn.finished()
  return jobId
}

function linesHolding(lines: string[], texts: readonly string[]): string[] {
  return lines.filter((line) => texts.some((text) => line.includes(text)))
}

/** The chat's own per-turn line naming `jobId` and the output choice (the parent's `[media] job` lines aside). */
function turnLine(lines: string[], jobId: string, output: string): string | undefined {
  return lines.find((line) => !line.startsWith('[media] ') && line.includes(jobId) && new RegExp(`\\b${output}\\b`).test(line))
}

test('MGCH-C-003.7 with "Log prompts and responses" off the daemon log holds no prompt text of a generate call, and the turn line names its job ID and output choice', async (t) => {
  const criterion = 'MGCH-C-003.7'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  rig.daemon.deps.store.update((c) => {
    c.requestLog.captureBodies = false
  })
  const chat = await rig.conversation()
  const lines = captureLog(t)

  const jobId = await toolCallToDone(rig, chat, { prompt: 'zebra-7f3a quartz lantern', negative_prompt: 'kiwi-91bd' }, 'call_private', criterion)
  assert.deepEqual(linesHolding(lines, ['zebra-7f3a', 'quartz lantern', 'kiwi-91bd']), [], `${criterion}: no log line holds the prompt or negative prompt`)
  assert.ok(turnLine(lines, jobId, 'auto'), `${criterion}: a chat log line names job ${jobId} and the output choice auto; lines: ${JSON.stringify(lines)}`)

  const forced = await forcedToDone(rig, chat, '/image zebra-7f3a', `${criterion} forced`)
  assert.deepEqual(linesHolding(lines, ['zebra-7f3a']), [], `${criterion}: the forced send leaves no prompt text in the log`)
  assert.ok(turnLine(lines, forced.jobId, 'image'), `${criterion}: a chat log line names forced job ${forced.jobId} and the output choice image`)

  // Control of the log probe itself: with the setting on, the prompt is logged as the existing setting allows.
  rig.daemon.deps.store.update((c) => {
    c.requestLog.captureBodies = true
  })
  await toolCallToDone(rig, chat, { prompt: 'zebra-7f3a logged' }, 'call_logged', `${criterion} setting on`)
  assert.ok(linesHolding(lines, ['zebra-7f3a logged']).length > 0, `${criterion}: with the setting on the prompt appears in the log`)
})

const TELEMETRY_SECRETS = ['zebra-7f3a', 'quartz', 'kiwi-91bd', 'lantern', 'mango-44c1', '31337', 'negative_prompt'] as const

/** Every file under `dir`, recursively, as text. */
function filesUnder(dir: string): { path: string; text: string }[] {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  return names.flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? filesUnder(path) : [{ path, text: readFileSync(path, 'utf8') }]
  })
}

test('MGCH-C-020.4 telemetry sent during a forced and a tool generation holds no prompt text and no tool arguments', async (t) => {
  const criterion = 'MGCH-C-020.4'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  rig.daemon.deps.store.update((c) => {
    c.telemetry.level = 'full'
  })
  // Consent on for the emitter (the test daemon's kill switch stays set, so nothing is ever uploaded).
  t.mock.method(Emitter.prototype, 'canSend', () => true)
  const payloads: string[] = []
  t.mock.method(Emitter.prototype, 'emit', (event: string, payload?: Record<string, unknown>) => {
    payloads.push(JSON.stringify({ event, payload }))
  })
  t.mock.method(Emitter.prototype, 'emitWithExtra', (event: string, payload: Record<string, unknown> | undefined, key: string, value: unknown) => {
    payloads.push(JSON.stringify({ event, payload, [key]: value }))
  })
  const chat = await rig.conversation()

  await forcedToDone(rig, chat, '/image zebra-7f3a quartz', `${criterion} forced`)
  await toolCallToDone(rig, chat, { prompt: 'kiwi-91bd lantern', negative_prompt: 'mango-44c1', seed: 31_337 }, 'call_telemetry', `${criterion} tool`)

  const leaks = payloads.filter((payload) => TELEMETRY_SECRETS.some((secret) => payload.includes(secret)))
  assert.deepEqual(leaks, [], `${criterion}: no telemetry payload holds a prompt or a tool argument`)
  const stored = filesUnder(join(rig.daemon.dataDir, 'telemetry')).filter((file) => TELEMETRY_SECRETS.some((secret) => file.text.includes(secret)))
  assert.deepEqual(stored.map((file) => file.path), [], `${criterion}: no queued or rolled-up telemetry file holds a prompt or a tool argument`)
})
