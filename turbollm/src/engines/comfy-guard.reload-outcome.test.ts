// The reload outcome of the split guard (gpu-guard-split GPGS-C-010, aligned with MGEN-C-036 and MGEN-C-116): a
// refused reload is kept and started again, a reload that cannot run on its engine is reported as a failed reload, and
// every reload attempt has exactly one outcome. Split only. Methods: flow:gpgs-refused-reload-kept,
// flow:gpgs-reload-not-runnable-reported, flow:gpgs-reload-outcome-sequences, and the `build: split` cases of
// flow:gpgs-replay-guard-vectors (gg-063 to gg-073).
import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import type { GpuHolder } from './comfy-guard'
import { Gate, type VectorOpts } from './test/test-support/guard-doubles'
import {
  type AttemptEvent,
  type GuardCase,
  type GuardOp,
  GuardRig,
  loadVectors,
  MODEL_M,
  replayGuardCase,
  rigInput,
  vectorOpts,
} from './test/test-support/guard-rig'
import { settle } from './test/test-support/manual-clock'
import { captureReloadFailures, type ReloadFailureRecord } from './test/test-support/reload-failure-capture'
import { eventually, SlotStandIn } from './test/test-support/slot-stand-in'

const GUARD_CASES = loadVectors<GuardCase>('gpgs_guard')
const SPLIT_CASES = GUARD_CASES.filter((guardCase) => guardCase.input.build === 'split')

function criteriaOf(guardCase: GuardCase): string {
  return (guardCase.note.match(/GPGS-C-\d{3}\.\d+/g) ?? []).join(' ')
}

for (const guardCase of SPLIT_CASES) {
  test(`${criteriaOf(guardCase)} split vector ${guardCase.id}: ${guardCase.note}`, async (t) => {
    const rig = await replayGuardCase(t, guardCase)
    assert.deepEqual(rig.effects, guardCase.expect.effects, `${guardCase.id}: effects in order`)
    assert.deepEqual(rig.reads, guardCase.expect.reads, `${guardCase.id}: reads`)
    const reported = guardCase.expect.effects.filter((effect) => effect.startsWith('reload failed ')).length
    assert.equal(rig.reloadFailures.length, reported, `${guardCase.id}: reload failures captured`)
    assert.equal(rig.engine.failedLoads.length, reported, `${guardCase.id}: failed-load states`)
  })
}

test('GPGS-C-010.9 split vectors gg-072 gg-073: a kept reload after the guard stopped names no model as failed', async (t) => {
  for (const id of ['gg-072', 'gg-073']) {
    const rig = await replayGuardCase(t, caseById(id))
    assert.equal(rig.engine.starts.length, 0, `${id}: nothing starts`)
    assert.deepEqual({ failures: rig.reloadFailures, failedLoads: rig.engine.failedLoads }, { failures: [], failedLoads: [] }, `${id}: nothing reported`)
    const namingFailure = rig.logs.filter((line) => line.text.includes(MODEL_M.model) && /fail/i.test(line.text))
    assert.deepEqual(namingFailure, [], `${id}: no log line names model-m as failed`)
  }
})

test('GPGS-C-010.1 GPGS-C-010.2 flow:gpgs-refused-reload-kept: the refusing holder releases before the refusal settles; M starts again with O and its cache', async (t) => {
  const rig = await GuardRig.build(t, rigInput({ settings: { gate: true, gate_node_path: true, cache: true, selected: 'e1' } }))
  await rig.acquire('gateNode')
  const spawn = new Gate()
  const rejection = new Gate()
  rig.engine.nextStart({ atSpawnPoint: () => spawn.opened, afterRefusal: () => rejection.opened })
  const reload = rig.guard.release('gateNode')
  await settle()
  await rig.acquire('queue')
  spawn.release()
  await settle()
  assert.deepEqual(
    { refused: rig.engine.refusals, warnings: rig.warnings(), failedLoads: rig.engine.failedLoads, failures: rig.reloadFailures.length },
    { refused: 1, warnings: [], failedLoads: [], failures: 0 },
    'GPGS-C-010.1: a refusal is no failure',
  )
  await rig.guard.release('queue')
  await settle()
  assert.deepEqual({ holders: rig.guard.holderList(), starts: rig.engine.starts.length }, { holders: [], starts: 0 })
  rejection.release()
  await assert.doesNotReject(reload)
  await settle()
  assert.deepEqual(
    {
      starts: rig.engine.starts.map((start) => ({ model: start.opts.model.key, options: start.opts.extraArgs })),
      holders: rig.guard.holderList(),
      suspended: rig.guard.snapshot().suspendedModelKey,
      engine: rig.engine.state,
      restores: rig.effects.filter((effect) => effect === 'restore cache model-m').length,
      warnings: rig.warnings(),
      failures: rig.reloadFailures.length,
    },
    { starts: [{ model: 'model-m', options: ['ctx', '8192'] }], holders: [], suspended: null, engine: 'running', restores: 1, warnings: [], failures: 0 },
    'GPGS-C-010.2: M starts again with its options and its cache is restored, with no further acquire or release',
  )

  const startsBefore = rig.engine.starts.length
  await rig.acquire('gateNode')
  const controlSpawn = new Gate()
  rig.engine.nextStart({ atSpawnPoint: () => controlSpawn.opened })
  rig.fire(rig.guard.release('gateNode'))
  await settle()
  await rig.acquire('queue')
  controlSpawn.release()
  await settle()
  assert.deepEqual(
    { startsSince: rig.engine.starts.length - startsBefore, suspended: rig.guard.snapshot().suspendedModelKey, held: rig.guard.isBlocked() },
    { startsSince: 0, suspended: 'model-m', held: true },
    'GPGS-C-010.1 control: while the refusing holder holds, M is kept and nothing starts',
  )
})

test('GPGS-C-010.5 GPGS-C-010.6 GPGS-C-010.7 flow:gpgs-reload-not-runnable-reported negative: a reload on the selected, registered engine reports nothing (gg-003)', async (t) => {
  const rig = await replayGuardCase(t, caseById('gg-003'))
  assert.deepEqual({ failures: rig.reloadFailures, failedLoads: rig.engine.failedLoads }, { failures: [], failedLoads: [] })
})

const standInSkip = process.platform === 'win32' ? 'the stand-in engine is a POSIX shell wrapper' : false

test('GPGS-C-010.5 GPGS-C-010.7 stand-in: with the real engine manager, a reload on an engine not selected or gone is reported once and spawns nothing', { skip: standInSkip }, async (t) => {
  const standIn = SlotStandIn.build(t)
  const failures: ReloadFailureRecord[] = []
  captureReloadFailures(standIn.guard, (failure) => failures.push(failure))
  const lines = captureLogLines(t)
  const m = await standIn.model('model-m')
  await standIn.load(m)
  const spawnsBefore = standIn.spawns().length

  await standIn.guard.acquire('gateNode')
  standIn.selectOtherEngine('e2')
  await assert.doesNotReject(standIn.guard.release('gateNode'))
  await settle()
  const status = standIn.manager.status()
  assert.equal(standIn.spawns().length, spawnsBefore, 'GPGS-C-010.5: nothing spawned')
  assert.equal(failures.length, 1, 'GPGS-C-010.5: one reload failure')
  assert.deepEqual({ model: failures[0].modelKey, options: failures[0].options.extraArgs }, { model: m.model.key, options: m.extraArgs })
  assert.ok(failures[0].reason.includes(standIn.engine.name), `the reason names the engine: ${failures[0].reason}`)
  assert.deepEqual({ state: status.state, message: status.err?.message }, { state: 'error', message: failures[0].reason }, 'the failed-load state with the reason')
  assert.equal(lines.filter((line) => line.includes('model-m') && line.includes(failures[0].reason)).length, 1, 'one log line names M and the reason')

  standIn.selectStandInEngine()
  await standIn.load(m)
  assert.equal(standIn.manager.status().state, 'running')
  const spawnsAfterLoad = standIn.spawns().length
  await standIn.guard.acquire('gateNode')
  standIn.unregisterEngine()
  await assert.doesNotReject(standIn.guard.release('gateNode'))
  await settle()
  const goneText = `${standIn.engine.name} was updated or removed while ComfyUI was rendering, so the model was not loaded again. Load it from Models.`
  assert.equal(standIn.spawns().length, spawnsAfterLoad, 'GPGS-C-010.7: nothing spawned')
  assert.deepEqual(standIn.manager.status().err?.message, goneText, 'GPGS-C-010.7: the failed-load state with the engine gone text')
  assert.deepEqual(
    failures.slice(1).map((failure) => ({ model: failure.modelKey, options: failure.options.extraArgs, reason: failure.reason })),
    [{ model: m.model.key, options: m.extraArgs, reason: goneText }],
    'GPGS-C-010.7: one reload failure with the engine gone text verbatim',
  )
  await eventually(() => standIn.manager.status().state !== 'starting', 'the engine settled')
})

const SEQUENCES = 300
const MODEL_P = vectorOpts('model-p')
const MODEL_D = vectorOpts('model-d')

interface SequenceRun {
  seed: number
  ops: GuardOp[]
  expectedModel: string
  outcome: string | null
  attemptViolation: string | null
}

test('GPGS-C-010.4 GPGS-C-010.8 flow:gpgs-reload-outcome-sequences: 300 seeded sequences', async (t) => {
  const runs: SequenceRun[] = []
  for (let seed = 1; seed <= SEQUENCES; seed++) runs.push(await runSequence(t, seed))

  await t.test('GPGS-C-010.4 the unloaded model or the last load asked is running, or reported as a failed reload; never neither', () => {
    const failing = runs.filter((run) => run.outcome !== null)
    assert.deepEqual(failing.slice(0, 5).map(describeRun), [], `${failing.length} of ${SEQUENCES} sequences end with neither`)
  })
  await t.test('GPGS-C-010.8 every announce line is followed by exactly one outcome for its attempt', () => {
    const failing = runs.filter((run) => run.attemptViolation !== null)
    assert.deepEqual(failing.slice(0, 5).map(describeRun), [], `${failing.length} of ${SEQUENCES} sequences break the pairing`)
  })
})

async function runSequence(t: TestContext, seed: number): Promise<SequenceRun> {
  const random = mulberry32(seed)
  const ops = generateOps(random)
  const rig = await GuardRig.build(t, rigInput())
  let expectedModel = MODEL_M.model
  for (const op of ops) {
    await rig.apply(op)
    if (op.op === 'user_load' || op.op === 'defer_load') expectedModel = (op.opts as VectorOpts).model
    // A load the guard does not defer is loaded at once by its caller.
    if (op.op === 'defer_load' && rig.effects.at(-1) === `load at once ${expectedModel}`) await rig.apply({ op: 'user_load', opts: op.opts })
    // A deferred load still waiting wins over a load paused after it (GPGS-C-005.1).
    expectedModel = rig.guard.deferredLoad()?.model.name ?? expectedModel
  }
  for (let turn = 0; turn < 4 && rig.guard.holderList().length > 0; turn++) await rig.apply({ op: 'release', holder: rig.guard.holderList()[0] })
  const ended = rig.guard.holderList().length === 0 && rig.guard.modelKeyReloading() === null
  return {
    seed,
    ops,
    expectedModel,
    outcome: ended ? endOutcomeProblem(rig, expectedModel) : 'holders or a reload remain after every release',
    attemptViolation: attemptPairingProblem(rig.attempts),
  }
}

function endOutcomeProblem(rig: GuardRig, expectedModel: string): string | null {
  if (rig.engine.state === 'running' && rig.engine.current?.model.name === expectedModel) return null
  const last = rig.reloadFailures.at(-1)
  const isReported = last?.modelName === expectedModel && rig.engine.state === 'error' && rig.engine.err === last.reason
  return isReported ? null : `engine ${rig.engine.state} with ${rig.engine.current?.model.name ?? 'no model'}, last failure ${last?.modelName ?? 'none'}`
}

/** An announce line with no outcome before the next announce line or the end, or one attempt reported failed twice. */
function attemptPairingProblem(attempts: readonly AttemptEvent[]): string | null {
  let open: { text: string; outcomes: AttemptEvent[] } | null = null
  const closeProblem = (): string | null => {
    if (!open) return null
    if (open.outcomes.length === 0) return `announce with no outcome: ${open.text}`
    const reported = open.outcomes.filter((event) => event.kind === 'outcome' && event.outcome === 'reported failure')
    return reported.length > 1 ? `one attempt reported failed ${reported.length} times: ${open.text}` : null
  }
  for (const event of attempts) {
    if (event.kind === 'announce') {
      const problem = closeProblem()
      if (problem) return problem
      open = { text: event.text, outcomes: [] }
    } else open?.outcomes.push(event)
  }
  return closeProblem()
}

function describeRun(run: SequenceRun): string {
  return `seed ${run.seed}: ${run.outcome ?? run.attemptViolation}; expected ${run.expectedModel}; ops ${JSON.stringify(run.ops)}`
}

function generateOps(random: () => number): GuardOp[] {
  const count = 4 + Math.floor(random() * 9)
  return Array.from({ length: count }, () => {
    const holder: GpuHolder = random() < 0.5 ? 'queue' : 'gateNode'
    const other: GpuHolder = holder === 'queue' ? 'gateNode' : 'queue'
    const choices: Array<() => GuardOp> = [
      () => ({ op: 'acquire', holder }),
      () => ({ op: 'release', holder }),
      () => ({ op: 'release', holder, acquire_before_spawn: other }),
      () => ({ op: 'release', holder, acquire_before_spawn: other, release_before_settle: other }),
      () => ({ op: 'release', holder, acquire_before_running: other }),
      () => ({ op: 'user_load', opts: MODEL_P }),
      () => ({ op: 'defer_load', opts: MODEL_D }),
      () => ({ op: 'set', selected: 'e2' }),
      () => ({ op: 'set', selected: 'e1' }),
      () => ({ op: 'engine_removed', engine: 'e1' }),
    ]
    return choices[Math.floor(random() * choices.length)]()
  })
}

/** A small seeded generator, so a failing seed replays the same sequence. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
}

function caseById(id: string): GuardCase {
  const found = GUARD_CASES.find((guardCase) => guardCase.id === id)
  if (!found) throw new Error(`no vector case ${id}`)
  return found
}

/** Every console line written while the test runs. */
function captureLogLines(t: TestContext): string[] {
  const lines: string[] = []
  const note = (...args: unknown[]) => {
    lines.push(args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(' '))
  }
  t.mock.method(console, 'log', note)
  t.mock.method(console, 'warn', note)
  t.mock.method(console, 'error', note)
  return lines
}
