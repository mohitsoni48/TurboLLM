// The whole-workflow percent over a render as ComfyUI really reports it (MGEN-C-105, MGEN-C-040.2), after the owner's
// clarify of revision 48: "each sampling step counts as one unit alongside each executed node, so a 20 step render
// moves steadily instead of 57 to 71 percent". The real daemon with the ComfyUI backend against comfy-stub running the
// job's graph node by node (`executesEveryNode`: every loader and encoder first, then the sampler's 20 steps, then
// decode and save), released one step at a time so each step's event is read at a known moment.
//
// Mechanism: domain/percent.ts workflowPercent over the backend's progress event (comfyui-backend.ts progress). With
// a sampler counted as one node of seven, the 20 steps share one seventh of the bar.
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { ComfyStub } from './test-support/comfy-stub'
import type { ReceivedEvent } from './test-support/event-log'
import { bootMediaDaemon, textToImage } from './test-support/media-daemon'
import { acceptedJobId, sharedRun, Teardown } from './test-support/progress-jobs'

const STEPS = 20
const END_DEADLINE_MS = 60_000
/** A step is one unit among the graph's nodes and its steps: each moves the bar by at least this much. */
const MIN_STEP_SHARE = 2
/** Roughly linear: no step moves the bar more than this many times as far as another. */
const MAX_STEP_RATIO = 1.5
/** Near the end of the bar once the last step is done, before the job's end. */
const NEAR_DONE = 85

describe('flow:mgen-progress-events, percent over a real ComfyUI sequence (clarify rev 48)', () => {
  const teardown = new Teardown()
  after(() => teardown.run())

  const run = sharedRun(async () => {
    const stub = await new ComfyStub().start()
    teardown.add(() => stub.stop())
    const daemon = await bootMediaDaemon({ comfyui: { url: stub.url } })
    teardown.add(() => daemon.stop())
    const log = daemon.subscribe()
    assert.equal(await log.opened, 200, 'the event channel answers the owner')
    stub.next({ stepsPerPass: STEPS, passes: 1, previews: 0, holdBeforeStep: 1, executesEveryNode: true })
    const job = acceptedJobId(await daemon.client.submit(textToImage('a small red lighthouse on a cliff')), 'job')
    const [prompt] = await stub.waitForPrompts(1)
    const percentAtStep: number[] = []
    const stepEvent = (step: number) => (e: ReceivedEvent) => e.event === 'mgen.job' && e.data.id === job && e.data.step === step && typeof e.data.percent === 'number'
    for (let step = 1; step <= STEPS; step++) {
      if (step > 1) stub.release(prompt.id, step)
      const event = await log.waitFor(stepEvent(step), `job at step ${step}`, 30_000)
      percentAtStep.push(event.data.percent as number)
    }
    stub.release(prompt.id)
    await log.waitForEnd(job, END_DEADLINE_MS)
    return { percentAtStep, nodes: Object.keys(prompt.graph).length }
  })

  it('MGEN-C-105 MGEN-C-040.2 (clarify rev 48) each of 20 sampling steps moves the percent by a near-equal share of the bar', async () => {
    const { percentAtStep, nodes } = await run()
    const moves = percentAtStep.slice(1).map((p, i) => p - percentAtStep[i])
    const shown = `graph of ${nodes} nodes, percent at steps 1..${STEPS}: ${percentAtStep.map((p) => p.toFixed(1)).join(', ')}`
    for (const [i, move] of moves.entries()) {
      assert.ok(move >= MIN_STEP_SHARE, `step ${i + 2} moved the percent by ${move.toFixed(2)}, less than one unit of nodes plus steps (${shown})`)
    }
    const ratio = Math.max(...moves) / Math.min(...moves)
    assert.ok(ratio <= MAX_STEP_RATIO, `steps move the percent unevenly (largest / smallest ${ratio.toFixed(2)}): ${shown}`)
  })

  it('MGEN-C-105 (clarify rev 48) the percent reaches near 100 by the last sampling step, before the job ends', async () => {
    const { percentAtStep, nodes } = await run()
    const last = percentAtStep[STEPS - 1]
    assert.ok(last >= NEAR_DONE, `percent at step ${STEPS} of a ${nodes} node graph is ${last.toFixed(1)}, below ${NEAR_DONE}`)
  })

})
