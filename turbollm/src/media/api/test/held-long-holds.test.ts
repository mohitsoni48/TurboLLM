// measure:mgap-long-holds (checks.md): requests held through long swaps are answered after the reload with no refusal
// and no close from the daemon (MGAP-C-030.1, MGAP-C-080.1, MGAP-C-080.7). The procedure takes 55 minutes, so it runs
// only when asked:
//
//   MGAP_MEASURE_LONG_HOLDS=1 TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 --test-timeout=Infinity \
//     src/media/api/test/held-long-holds.test.ts
//
// MGAP_LONG_HOLDS_SCALE (default 1) multiplies every duration, for a rehearsal of the procedure (0.02 runs it in about
// a minute); only a run at scale 1 on the reference machine is the measurement. Each request is sampled once a minute
// of the scaled clock, and every sample is printed, so a failure names the minute it happened. The engine-slot wait is
// left at its production default (600 s), which runs 2 and 3 outlast at scale 1.
//
// The test-backend stands in for comfy-stub (a render held for the run's length); the in-process daemon stands in for
// the release build. Outside the measurement, the scaled check at the end of this file always runs: a chat completion
// held for longer than a 2 s engine-slot wait (the gateway seam) is answered 200, never engine_busy.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { chatBody, HeldRig, type SwapMode } from './test-support/held-rig'
import type { WireRequest } from './test-support/held-wire-client'

const MEASURE = process.env.MGAP_MEASURE_LONG_HOLDS === '1'
const SCALE = Number(process.env.MGAP_LONG_HOLDS_SCALE ?? '1')
const MINUTE_MS = 60_000 * SCALE
const REFUSAL = /ComfyUI is rendering|engine_busy|"status":503/
const SKIP_MEASURE = !MEASURE && 'measure:mgap-long-holds runs only with MGAP_MEASURE_LONG_HOLDS=1 (55 minutes at scale 1)'
const SKIP_WINDOWS = process.platform === 'win32' && 'the stand-in engine is a POSIX shell wrapper'

interface Sampled {
  name: string
  request: WireRequest
}

/** Samples every request once a scaled minute for `minutes`, failing at the first refusal or daemon-side close. */
async function sampleWhileHeld(requests: readonly Sampled[], minutes: number, run: string): Promise<void> {
  for (let minute = 1; minute <= minutes; minute++) {
    await delay(MINUTE_MS)
    for (const { name, request } of requests) {
      console.info(`[measure:mgap-long-holds] ${run} minute ${minute}: ${name} ${request.describe().slice(0, 120)}`)
      assert.doesNotMatch(request.text, REFUSAL, `${run} minute ${minute}: ${name} received a refusal`)
      assert.equal(request.settled, false, `${run} minute ${minute}: ${name} was answered or closed while held: ${request.describe()}`)
    }
  }
}

async function heldRun(t: Parameters<typeof HeldRig.boot>[0], run: string, mode: SwapMode, minutes: number, withImage: boolean): Promise<void> {
  const rig = await HeldRig.boot(t, { criterion: run, gate: mode === 'gate' })
  await rig.loadModel(rig.models.M)
  const swap = await rig.swap(mode)
  const sampled: Sampled[] = [{ name: 'chat completion', request: rig.v1('/v1/chat/completions', chatBody(rig.models.M.name, `${run}-chat`)) }]
  if (withImage) sampled.push({ name: 'image request B', request: rig.v1('/v1/images/generations', { prompt: 'a red fox' }) })
  await sampleWhileHeld(sampled, minutes, run)
  await swap.end()
  await rig.waitLoaded(rig.models.M)
  await Promise.all(sampled.map((s) => s.request.done))
  for (const { name, request } of sampled) {
    assert.equal(request.status, 200, `${run}: ${name} after the reload: ${request.describe()}`)
    assert.doesNotMatch(request.text, REFUSAL, `${run}: ${name} carries no refusal`)
  }
}

test('MGAP-C-030.1 MGAP-C-080.1 measure:mgap-long-holds run 1: an image request and a chat completion made at the start of a fifteen-minute render are answered 200 after it, with no refusal or close', { skip: SKIP_MEASURE || SKIP_WINDOWS, timeout: Number.POSITIVE_INFINITY }, async (t) => {
  await heldRun(t, 'run 1', 'queue', 15, true)
})

test('MGAP-C-080.7 measure:mgap-long-holds run 2: a chat completion held through a twenty-minute render, longer than the engine-slot wait, answers 200 with no engine_busy', { skip: SKIP_MEASURE || SKIP_WINDOWS, timeout: Number.POSITIVE_INFINITY }, async (t) => {
  await heldRun(t, 'run 2', 'queue', 20, false)
})

test('MGAP-C-080.7 measure:mgap-long-holds run 3: a chat completion held through a twenty-minute gate-only hold answers 200 with no engine_busy', { skip: SKIP_MEASURE || SKIP_WINDOWS, timeout: Number.POSITIVE_INFINITY }, async (t) => {
  await heldRun(t, 'run 3', 'gate', 20, false)
})

test('MGAP-C-080.7 (scaled) a chat completion held for longer than a 2 s engine-slot wait answers 200 after the reload, never engine_busy', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await HeldRig.boot(t, { criterion: 'MGAP-C-080.7 scaled', gate: true, gateway: { gateAcquireTimeoutMs: 2_000 } })
  await rig.loadModel(rig.models.M)
  const swap = await rig.swap('gate')
  const chat = rig.v1('/v1/chat/completions', chatBody(rig.models.M.name, 'long-hold'))
  await delay(5_000)
  assert.equal(chat.settled, false, `MGAP-C-080.7: held past the slot wait: ${chat.describe()}`)
  await swap.end()
  await rig.waitLoaded(rig.models.M)
  await chat.done

  assert.equal(chat.status, 200, `MGAP-C-080.7: ${chat.describe()}`)
  assert.doesNotMatch(chat.text, /engine_busy/, 'MGAP-C-080.7: no engine_busy')
})
