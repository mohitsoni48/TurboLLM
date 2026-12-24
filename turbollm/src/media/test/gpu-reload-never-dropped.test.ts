// flow:mgen-reload-never-dropped (MGEN-C-036.4, MGEN-C-036.5): 200 seeded random sequences of job submissions, gate
// node acquires and releases and short waits, each ending with no holder, over the real daemon (GpuRig, gate toggle on,
// shares GPU on). After each, M runs with options O or its reload failure was reported; never stopped with neither.
// Across all of them, every log line announcing that a model is being loaded again is followed, before the next one,
// by exactly one outcome line for that model: loaded, refused because the GPU is held, or failed with its reason.
// The log wording is the plan's (section 11.3 B). A failing iteration is reported with its seed and op sequence.
// The method's waits of 0 to 3 s are scaled to 0 to 300 ms so the 200 iterations fit one test run; the orderings the
// waits produce are the same (before, during or after a render, unload or reload).
import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import { eventually, GpuRig } from './test-support/gpu-rig'
import { LOAD_OPTIONS_CTX, startedWithCtx } from './test-support/gpu-stand-in'

const SKIP_WINDOWS = process.platform === 'win32' && 'the stand-in engine is a POSIX shell wrapper'
const ITERATIONS = 200
const FIRST_SEED = 4_801
const MAX_WAIT_MS = 300

const ANNOUNCE = /\[comfy-guard\] ComfyUI released the GPU — reloading (.+)\.$/
const OUTCOMES = [/\[comfy-guard\] reloaded (.+)\.$/, /\[comfy-guard\] reload of (.+) refused: /, /\[comfy-guard\] (.+): reload after ComfyUI failed: .+$/]

type Op = { op: 'submit' } | { op: 'gate_acquire' } | { op: 'gate_release' } | { op: 'wait'; ms: number }

/** mulberry32: a small seeded generator, so an iteration replays from its seed. */
function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
}

/** 4 to 12 random ops; a gate release only after a gate acquire it releases. */
function randomOps(random: () => number): Op[] {
  const ops: Op[] = []
  let isGateHolding = false
  const count = 4 + Math.floor(random() * 9)
  while (ops.length < count) {
    const pick = Math.floor(random() * 4)
    if (pick === 0) ops.push({ op: 'submit' })
    else if (pick === 1 && !isGateHolding) {
      ops.push({ op: 'gate_acquire' })
      isGateHolding = true
    } else if (pick === 2 && isGateHolding) {
      ops.push({ op: 'gate_release' })
      isGateHolding = false
    } else if (pick === 3) ops.push({ op: 'wait', ms: Math.floor(random() * MAX_WAIT_MS) })
  }
  if (isGateHolding) ops.push({ op: 'gate_release' })
  return ops
}

/** Every `[comfy-guard]` line the daemon logs, in order. */
function guardLog(t: TestContext): string[] {
  const lines: string[] = []
  for (const level of ['log', 'warn'] as const) {
    t.mock.method(console, level, (...args: unknown[]) => {
      const line = args.map(String).join(' ')
      if (line.includes('[comfy-guard]')) lines.push(line)
    })
  }
  return lines
}

/** The first announce line not followed, before the next announce, by exactly one outcome line naming its model. */
function unpairedAnnounce(lines: string[]): string | null {
  const announces = lines.flatMap((line, index) => (ANNOUNCE.test(line) ? [index] : []))
  for (const [n, at] of announces.entries()) {
    const model = ANNOUNCE.exec(lines[at])?.[1]
    const until = announces[n + 1] ?? lines.length
    const outcomes = lines.slice(at + 1, until).filter((line) => OUTCOMES.some((outcome) => outcome.exec(line)?.[1] === model))
    if (outcomes.length !== 1) return `${lines[at]} followed by ${JSON.stringify(lines.slice(at + 1, until))}`
  }
  return null
}

async function runOps(rig: GpuRig, ops: Op[]): Promise<string[]> {
  const jobs: string[] = []
  for (const step of ops) {
    if (step.op === 'submit') jobs.push(await rig.submit(`random ${jobs.length}`))
    else if (step.op === 'gate_acquire') assert.equal((await rig.gateAcquire()).status, 200, 'gate acquire')
    else if (step.op === 'gate_release') assert.equal((await rig.gateRelease()).status, 200, 'gate release')
    else await new Promise((resolve) => setTimeout(resolve, step.ms))
  }
  return jobs
}

test('MGEN-C-036.4 MGEN-C-036.5 across 200 seeded random sequences no reload is dropped, and every reload announce gets exactly one outcome line', { skip: SKIP_WINDOWS, timeout: 1_800_000 }, async (t) => {
  const rig = await GpuRig.boot(t, { criterion: 'MGEN-C-036.4', gate: true })
  await rig.loadModel(rig.models.M)
  const log = guardLog(t)

  for (let iteration = 0; iteration < ITERATIONS; iteration++) {
    const seed = FIRST_SEED + iteration
    const ops = randomOps(seeded(seed))
    const replay = `iteration ${iteration}, seed ${seed}, ops ${JSON.stringify(ops)}`
    const fromLine = log.length
    const fromEvent = rig.log.events.length
    const fromStart = rig.starts().length

    for (const job of await runOps(rig, ops)) await rig.log.waitForEnd(job, 60_000)
    await eventually(() => ['running', 'error'].includes(rig.daemon.deps.manager.status().state), `MGEN-C-036.4: the engine runs or reports a failure (${replay})`, 60_000)
    const end = await rig.engineStatus()

    if (end.state === 'running') {
      const latest = rig.starts().at(-1)
      assert.ok(latest && latest.model === 'model-m' && startedWithCtx(latest, LOAD_OPTIONS_CTX), `MGEN-C-036.4: the running model is not M with options O (${replay})`)
    } else {
      const reported = rig.log.events.slice(fromEvent).some((event) => event.event === 'engine.reload_failed')
      assert.ok(reported, `MGEN-C-036.4: the engine stopped with neither M running nor a reported reload failure (${replay}; starts ${rig.starts().length - fromStart})`)
    }
    const unpaired = unpairedAnnounce(log.slice(fromLine))
    assert.equal(unpaired, null, `MGEN-C-036.5: ${unpaired} (${replay})`)
  }
})
