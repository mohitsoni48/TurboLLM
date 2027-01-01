// Owner-approved fixes in the model router, tested before the fix (plan "Suspected bugs"):
// - SB-22: with auto-swap off, a request held by ModelRouter.route() is answered after the guard's reload of the
//   swapped-out model, not refused 503 "No model loaded" the moment the hold ends (MGEN-C-031.1, MGEN-C-031.4): the
//   router waits on the guard's own predicate (ComfyGuard.waitsForGpu / whenFree), which counts the reload phase.
// - SB-25: during a swap, route() holds a request naming an alias the library does not know (gpt-4o) instead of
//   refusing it 503 "No model matching", and the loaded model answers it after the reload, as it does with no swap
//   (MGEN-C-031.1).
// The router is driven directly (deps.modelRouter.route, as the Jev endpoints and the façade call it) and over /v1. The
// reload is kept `starting` (the stand-in's held readiness) so the moment between the end of the hold and the model
// being loaded is observed, not raced.
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 --test-timeout=120000 src/media/api/test/held-router.test.ts
import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { test } from 'node:test'
import type { RouteResult } from '../../../gateway/model-router'
import { assertHeld, type Tracked, track } from '../../test/test-support/gpu-requests'
import { GpuRig } from '../../test/test-support/gpu-rig'
import { chatBody, HeldRig, type SwapMode, SWAP_MODES } from './test-support/held-rig'

const SKIP_WINDOWS = process.platform === 'win32' && 'the stand-in engine is a POSIX shell wrapper'

/** A swap of M in `mode` on the parent rig; `end` lets it go. */
async function swapOut(rig: GpuRig, mode: SwapMode): Promise<{ end(): Promise<void> }> {
  if (mode === 'queue') {
    const job = await rig.submit('swap', { holdBeforeStep: 0 })
    await rig.stage(job, 'rendering')
    await rig.waitUnloaded()
    return {
      async end() {
        rig.backend.release(job)
        await rig.ended(job)
      },
    }
  }
  await (await rig.gateAcquire()).text()
  await rig.waitUnloaded()
  return {
    async end() {
      await (await rig.gateRelease()).text()
    },
  }
}

async function bootLoaded(t: TestContext, criterion: string, mode: SwapMode, autoSwap: boolean): Promise<GpuRig> {
  const rig = await GpuRig.boot(t, {
    criterion,
    gate: mode === 'gate',
    configure: (c) => {
      c.gateway.autoSwap = autoSwap
    },
  })
  await rig.loadModel(rig.models.M)
  return rig
}

/** Ends the swap with M's reload held `starting`, checks `request` is still held then, and lets the reload finish. */
async function endWithReloadHeld(rig: GpuRig, swap: { end(): Promise<void> }, request: Tracked<RouteResult>, what: string): Promise<void> {
  const startsBefore = rig.starts().length
  rig.engine.control({ holdLoads: true })
  await swap.end()
  await rig.waitStarts(startsBefore + 1)
  await assertHeld(request, rig.settleStarts(), `${what}, while M's reload is starting`)
  rig.engine.control({})
  await rig.waitLoaded(rig.models.M)
}

/** The target M serves once loaded. */
function targetOfM(rig: GpuRig): string | null {
  return rig.daemon.deps.manager.target()
}

for (const mode of SWAP_MODES) {
  test(`SB-22 MGEN-C-031.1 MGEN-C-031.4 with auto-swap off, a request held by the model router during a ${mode} swap is answered after M's reload, not refused "No model loaded" when the hold ends`, { skip: SKIP_WINDOWS }, async (t) => {
    const rig = await bootLoaded(t, 'SB-22', mode, false)
    const swap = await swapOut(rig, mode)
    const request = track(rig.daemon.deps.modelRouter.route(''))
    await assertHeld(request, rig.settleStarts(), `SB-22 (${mode}) during the swap`)
    await endWithReloadHeld(rig, swap, request, `SB-22 (${mode})`)
    const settled = await request.result

    assert.ok(settled.ok, `SB-22 (${mode}): ${request.describe()}`)
    assert.deepEqual(settled.value, { target: targetOfM(rig) }, `SB-22 (${mode}): routed to M once it is loaded again: ${request.describe()}`)
  })

  test(`SB-25 MGEN-C-031.1 during a ${mode} swap, the model router holds a request naming an alias the library does not know, and M answers it after the reload`, { skip: SKIP_WINDOWS }, async (t) => {
    const rig = await bootLoaded(t, 'SB-25', mode, true)
    const control = await rig.daemon.deps.modelRouter.route('gpt-4o')
    assert.deepEqual(control, { target: targetOfM(rig) }, 'SB-25 control: with no swap, the loaded model answers an unknown alias')
    const swap = await swapOut(rig, mode)
    const request = track(rig.daemon.deps.modelRouter.route('gpt-4o'))
    await assertHeld(request, rig.settleStarts(), `SB-25 (${mode}) during the swap`)
    await endWithReloadHeld(rig, swap, request, `SB-25 (${mode})`)
    const settled = await request.result

    assert.ok(settled.ok, `SB-25 (${mode}): ${request.describe()}`)
    assert.deepEqual(settled.value, { target: targetOfM(rig) }, `SB-25 (${mode}): answered by M after the reload: ${request.describe()}`)
  })
}

test('SB-22 MGAP-C-080.1 with auto-swap off, a /v1 chat completion naming no model held during a gate hold answers 200 after M\'s reload, not 503 "No model loaded"', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await HeldRig.boot(t, { criterion: 'SB-22 /v1', gate: true, autoSwap: false })
  await rig.loadModel(rig.models.M)
  const swap = await rig.swap('gate')
  const startsBefore = rig.starts().length
  const chat = rig.v1('/v1/chat/completions', { messages: chatBody('', 'no-model').messages })
  await rig.checkpoint()
  assert.equal(chat.settled, false, `SB-22 /v1: held during the gate hold: ${chat.describe()}`)
  rig.holdLoads()
  await swap.end()
  await rig.waitStarts(startsBefore + 1)
  await rig.checkpoint()
  assert.equal(chat.settled, false, `SB-22 /v1: still held while M's reload is starting: ${chat.describe()}`)
  rig.releaseLoads()
  await chat.done

  assert.equal(chat.status, 200, `SB-22 /v1: ${chat.describe()}`)
  assert.equal(rig.engine.requestsMarked('no-model')[0]?.model, rig.models.M.name, 'SB-22 /v1: answered by M')
})
