// flow:chef-availability-late-answer (CHEF-C-082.1, CHEF-C-082.2, CHEF-C-108): a probe that started before a newer
// recorded one is ignored when it answers last: nothing is published for it and the owner keeps the newer value. On
// the base each probe publishes from its own answer, so the held health answer publishes unreachable after ready.
import assert from 'node:assert/strict'
import { describe, it, type TestContext } from 'node:test'
import { availabilityRig, availabilityStates, settle } from './test-support/availability-rig'

/** The late health answer: held this long, then answered as ComfyUI not answering. */
const LATE_ANSWER_MS = 2_000

describe('flow:chef-availability-late-answer', () => {
  async function lateAnswerScene(t: TestContext) {
    const rig = await availabilityRig(t)
    const log = rig.daemon.subscribe()
    await log.waitFor((e) => e.event === 'mgen.snapshot', 'the snapshot')
    await settle()
    const healthBefore = rig.healthRequests()
    rig.front.fault({ path: '/system_stats', holdMs: LATE_ANSWER_MS, answer: { status: 502, body: { error: 'not running' } } })
    const earlyStatus = rig.statusRead()
    await waitForHealthRequest(rig, healthBefore + 1)
    const from = log.events.length

    await rig.startEngine()
    const availability = await rig.availabilityRead()
    const early = await earlyStatus
    await new Promise((resolve) => setTimeout(resolve, 500))
    await settle()
    return { rig, log, from, availability, early }
  }

  it('CHEF-C-082.1 with the engine stub delaying one health answer by 2 seconds, a status read started, then the engine started, then an availability read: a subscriber receives ready and no unreachable after it (10 runs)', async (t) => {
    for (let run = 0; run < 10; run++) {
      const { log, from, availability } = await lateAnswerScene(t)

      assert.equal(availability, 'ready', `run ${run}: the availability read answers ready`)
      const states = availabilityStates(log, from)
      const ready = states.indexOf('ready')
      assert.ok(ready >= 0, `run ${run}: the subscriber received ready: ${JSON.stringify(states)}`)
      assert.deepEqual(states.slice(ready + 1), [], `run ${run}: nothing after ready, the held answer is ignored: ${JSON.stringify(states)}`)
      log.close()
    }
  })

  it('CHEF-C-082.2 after the delayed answer arrives, the status read answers ready', async (t) => {
    const { rig, log } = await lateAnswerScene(t)

    assert.equal(await rig.statusRead(), 'ready')
    assert.deepEqual(availabilityStates(log).slice(-1), ['ready'], 'the last published state is ready')
    log.close()
  })
})

async function waitForHealthRequest(rig: { healthRequests(): number }, count: number): Promise<void> {
  for (let waited = 0; rig.healthRequests() < count; waited += 10) {
    assert.ok(waited < 5_000, `the held health request reached the engine's address (${rig.healthRequests()} of ${count})`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}
