// The GPU rig takes its engine and boot options (docs/dexter/test-support-web-typescript-plan.md section 4.3):
// - TSUP-C-022.1, TSUP-C-022.2, TSUP-C-022.3 flow:tsup-gpu-rig-injection: two stand-in engines built by the test, the
//   engine probe (records requests, answers `probe reply`) and the default stand-in (answers `stand-in reply`), each
//   booted in its own GPU rig, the first with a gateway boot option that counts its reads; both rigs run at once and
//   each engine answers by its own script.
// - TSUP-C-022.3, TSUP-C-022.4 inspect:tsup-gpu-rig-no-copies: the stand-in takes its script at construction, nothing
//   else writes a stand-in's script file, and the held-request rig wraps the GPU rig.
//
// `settleStarts` reads the process-wide `Manager.anyStarting()`, which sees both rigs, so this flow waits on each
// rig's own engine status instead (plan section 4.3).
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 --test-timeout=60000 src/media/test/gpu-rig-injection.test.ts
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { PROBE_REPLY, ProbeEngine } from '../api/test/test-support/held-engine'
import { GpuRig } from './test-support/gpu-rig'
import { STAND_IN_REPLY, StandInEngine } from './test-support/gpu-stand-in'

const TEST_DIR = dirname(fileURLToPath(import.meta.url))
const SRC_DIR = resolve(TEST_DIR, '../..')
const STAND_IN_MODULE = join(TEST_DIR, 'test-support', 'gpu-stand-in.ts')
const HELD_RIG_MODULE = resolve(TEST_DIR, '../api/test/test-support/held-rig.ts')
const HELD_ENGINE_MODULE = resolve(TEST_DIR, '../api/test/test-support/held-engine.ts')
const CALL_DEADLINE_MS = 30_000
const SKIP_WINDOWS = process.platform === 'win32' && 'the stand-in engine is a POSIX shell wrapper'

/** The gateway boot option, counting how often a request reads it: every /v1/* request reads `clientIdleMs` once. */
function countingGateway() {
  const reads = { count: 0 }
  const gateway = {
    get clientIdleMs() {
      reads.count++
      return 120_000
    },
  }
  return { gateway, reads }
}

/** One chat completion through the rig daemon's gateway whose first user message is `marker`; answers the reply. */
async function chatReply(rig: GpuRig, marker: string): Promise<string> {
  const res = await fetch(`${rig.daemon.origin}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: rig.models.M.name, messages: [{ role: 'user', content: marker }] }),
    signal: AbortSignal.timeout(CALL_DEADLINE_MS),
  })
  const body = await res.text()
  assert.equal(res.status, 200, `the chat completion "${marker}" answered ${res.status} ${body.slice(0, 300)}`)
  return (JSON.parse(body) as { choices: { message: { content: string } }[] }).choices[0].message.content
}

test('TSUP-C-022.1 TSUP-C-022.2 TSUP-C-022.3 two GPU rigs run at once, each on the stand-in engine the test passed in, and the first passes its gateway boot option to its daemon', { skip: SKIP_WINDOWS, timeout: 120_000 }, async (t) => {
  const probe = new ProbeEngine()
  const { gateway, reads } = countingGateway()
  const first = await GpuRig.boot(t, { criterion: 'TSUP-C-022.1', engine: probe, boot: { gateway } })
  await first.loadModel(first.models.M)
  const readsBefore = reads.count
  const firstReply = await chatReply(first, 'tsup-first-rig')

  assert.ok(first.engine === probe, 'TSUP-C-022.1: the rig runs the engine the test passed in')
  assert.deepEqual(probe.starts().map((s) => s.model), ['model-m'], 'TSUP-C-022.1: the passed-in engine recorded the rig’s one model start')
  assert.equal(probe.requestsMarked('tsup-first-rig').length, 1, 'TSUP-C-022.1: the passed-in engine recorded the request')
  assert.equal(firstReply, PROBE_REPLY, 'TSUP-C-022.1: the reply came from the engine probe’s script')
  assert.ok(reads.count > readsBefore, 'TSUP-C-022.2: the daemon’s gateway read the gateway boot option the test passed in')

  const standIn = new StandInEngine()
  const second = await GpuRig.boot(t, { criterion: 'TSUP-C-022.3', engine: standIn })
  await second.loadModel(second.models.M)
  const secondReply = await chatReply(second, 'tsup-second-rig')
  const firstAgain = await chatReply(first, 'tsup-first-rig-again')

  assert.ok(second.engine === standIn, 'TSUP-C-022.3: the second rig runs the engine the test passed in')
  assert.deepEqual(standIn.starts().map((s) => s.model), ['model-m'], 'TSUP-C-022.3: the second engine recorded its rig’s one model start')
  assert.equal(secondReply, STAND_IN_REPLY, 'TSUP-C-022.3: the second rig answers by the default stand-in script')
  assert.equal(firstAgain, PROBE_REPLY, 'TSUP-C-022.3: the first rig still answers by the engine probe’s script while the second runs')
  assert.equal(probe.requestsMarked('tsup-first-rig-again').length, 1, 'TSUP-C-022.3: the engine probe recorded the first rig’s later request')
  assert.equal(probe.requestsMarked('tsup-second-rig').length, 0, 'TSUP-C-022.3: the second rig’s request did not reach the engine probe')
})

/** The code of a TypeScript source with its comments removed. */
function codeOf(file: string): string {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest)
  return ts.createPrinter({ removeComments: true }).printFile(source)
}

/** Every TypeScript module under src/ that is test code: a test file or a module in a test folder. */
function testSources(): string[] {
  const found: string[] = []
  const walk = (dir: string, inTest: boolean) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue
      const path = join(dir, entry.name)
      const isTestDir = inTest || entry.name === 'test' || entry.name === 'test-support'
      if (entry.isDirectory()) walk(path, isTestDir)
      else if (entry.name.endsWith('.ts') && (inTest || /\.test\.tsx?$/.test(entry.name))) found.push(path)
    }
  }
  walk(SRC_DIR, false)
  return found
}

test('TSUP-C-022.3 the stand-in engine takes its script as a constructor argument', () => {
  assert.match(codeOf(STAND_IN_MODULE), /constructor\(\s*((public|private|readonly)\s+)*script\b/, 'StandInEngine’s constructor takes no script')
})

test('TSUP-C-022.3 no helper other than the stand-in engine writes to a stand-in’s script file', () => {
  const writers = testSources()
    .filter((file) => file !== STAND_IN_MODULE && file !== fileURLToPath(import.meta.url))
    .filter((file) => codeOf(file).includes('stand-in-engine.js'))
    .map((file) => relative(SRC_DIR, file))
  assert.deepEqual(writers, [])
})

test('TSUP-C-022.4 the held-request rig boots through the GPU rig and holds no engine configuration or library mock', () => {
  const code = codeOf(HELD_RIG_MODULE)
  const copies = ['configureEngine', 'mockLibrary', 'mock.module', 'Scanner.prototype', 'bootMediaDaemon'].filter((name) => code.includes(name))
  assert.deepEqual(copies, [], 'held-rig.ts repeats what the GPU rig does')
  assert.match(code, /GpuRig\.boot\(/, 'held-rig.ts does not boot through GpuRig.boot')
})

test('TSUP-C-022.4 the engine probe builds a stand-in with its own script instead of overwriting the script file', () => {
  const code = codeOf(HELD_ENGINE_MODULE)
  assert.match(code, /super\(\s*PROBE_\w+\s*\)/, 'ProbeEngine does not pass its script to the StandInEngine constructor')
  assert.doesNotMatch(code, /writeFileAtomicSync|writeFileSync/, 'held-engine.ts writes a file of its own')
})
