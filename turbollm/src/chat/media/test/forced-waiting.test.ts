// flow:mgch-waiting-message (MGCH-C-050.1, .3, .4), measure:mgch-wait-without-time-limit (MGCH-C-050.2),
// flow:mgch-wait-failure-ahead (MGCH-C-052.2), flow:mgch-wait-reload-failure (MGCH-C-053.1) and flow:mgch-wait-stop
// (MGCH-C-054.1, .2), daemon half: a plain send while the chat model is swapped out for media generation is held
// (the parent's heldTurn, MGEN-C-031) and now says so on its stream (`waiting {count}`, then `waiting {reloading,
// model}`, waiting-turn.ts). The notice text and its polling are the web helper's. SB-5 (the stopped held reply's
// stored state) is out of scope: MGCH-C-054 asserts only the queue, the cancels and the model requests.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { eventually } from '../../../media/test/test-support/gpu-rig'
import { ManualClock } from '../../../media/test/test-support/media-daemon'
import { ChatMediaRig } from './test-support/chat-media-rig'
import { chatText } from './test-support/chat-vectors'
import { jobSnapshot, onlyGenerationPart, sendForced, storedMessage } from './test-support/forced-send'
import { releaseToEnd, swapOutForJobs, waitingForReload, waitingWithCount } from './test-support/forced-wait'

const HELLO_BACK = 'hello back'
/** After the reload (the positive checkpoint), how long a model request for a stopped held turn is watched for: the
 *  held turn would run right after the hold's end. */
const NO_REQUEST_WINDOW_MS = 1_000

describe('flow:mgch-waiting-message (daemon half)', () => {
  it('MGCH-C-050.1 a send held behind three jobs sends waiting {count: 3}, then {count: 2} after one job ends', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-050.1', sharesGpu: true })
    const jobs = await swapOutForJobs(rig, [{}, {}, {}])
    const conv = await rig.conversation()

    const turn = rig.send(conv, { content: 'hello' })
    await waitingWithCount(turn, 3)
    await releaseToEnd(rig, jobs[0])
    await waitingWithCount(turn, 2)

    assert.equal(turn.settled, false, 'the turn is still open')
    assert.equal(rig.script.requests.length, 0, 'the model was not asked while it was swapped out')
    assert.deepEqual(
      turn.named('waiting').map((f) => f.data.count),
      [3, 2],
      'one waiting frame when held and one as the count dropped',
    )
  })

  it('MGCH-C-050.3 after every job ends and the model is reloaded, the held reply streams "hello back" with no further send', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-050.3', sharesGpu: true })
    const jobs = await swapOutForJobs(rig, [{}, {}])
    const conv = await rig.conversation()
    rig.script.next({ text: HELLO_BACK })

    const turn = rig.send(conv, { content: 'hello' })
    await waitingWithCount(turn, 2)
    for (const job of jobs) await releaseToEnd(rig, job)
    await turn.finished()

    assert.equal(turn.replyText(), HELLO_BACK)
    assert.equal(turn.named('error').length, 0, 'no error')
    assert.equal(rig.script.requests.length, 1, 'the held message reached the model once')
    assert.deepEqual(
      (await rig.messages(conv)).map((m) => m.role),
      ['user', 'assistant'],
      'no second send was needed',
    )
  })

  it('MGCH-C-050.4 after the last job ends, with the reload held, the turn sends waiting {reloading: true, model} with no count', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-050.4', sharesGpu: true })
    const [job] = await swapOutForJobs(rig, [{}])
    const conv = await rig.conversation()
    rig.script.next({ text: HELLO_BACK })
    const turn = rig.send(conv, { content: 'hello' })
    await waitingWithCount(turn, 1)

    rig.engineControl({ holdLoads: true })
    await releaseToEnd(rig, job)
    const reloading = await waitingForReload(turn)

    assert.equal(reloading.data.model, rig.modelName, 'the frame names the chat model')
    assert.equal(reloading.data.count, undefined, 'and no count')
    rig.engineControl({ holdLoads: false })
    await turn.finished()
    assert.equal(turn.replyText(), HELLO_BACK)
  })
})

describe('measure:mgch-wait-without-time-limit', () => {
  // The existing chat timeouts this wait outlasts (read from the code): the engine's readiness wait
  // (engines/manager.ts READINESS_TIMEOUT_MS, 10 min, the longest), the gateway's idle client cut
  // (gateway/gateway.ts CLIENT_IDLE_MS, 2 min), compaction's gate and summarisation waits
  // (chat/chat-compaction.ts COMPACTION_GATE_TIMEOUT_MS and SUMMARIZATION_TIMEOUT_MS, 1 min each), the title call
  // (chat/chat-routes.ts AbortSignal.timeout(20_000)) and a finished run's retention (chat/chat-runs.ts
  // DEFAULT_RETAIN_MS, 30 s). The web client sets no request timeout on the chat stream. The wait runs 65 minutes.
  const STEP_MS = 5_000
  const MINUTE_MS = 60_000
  const HELD_MINUTES = 65

  it('MGCH-C-050.2 a send held for 65 minutes behind one job stays open with no error and is answered after the reload', async (t) => {
    const clock = new ManualClock()
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-050.2', sharesGpu: true, clock })
    const steps = (HELD_MINUTES * MINUTE_MS) / STEP_MS
    const [job] = await swapOutForJobs(rig, [{ stepsPerPass: steps, previews: 0 }])
    const conv = await rig.conversation()
    rig.script.next({ text: HELLO_BACK })
    const turn = rig.send(conv, { content: 'hello' })
    await waitingWithCount(turn, 1)
    const progress = () => rig.backend.emitted.filter((e) => e.jobId === job && e.type === 'progress').length

    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
    for (let step = 1; step <= steps; step++) {
      clock.advance(STEP_MS)
      t.mock.timers.tick(STEP_MS)
      rig.backend.release(job, step)
      await eventually(() => progress() >= step, `MGCH-C-050.2: progress step ${step}`)
      if ((step * STEP_MS) % MINUTE_MS !== 0) continue
      const minute = (step * STEP_MS) / MINUTE_MS
      assert.equal(turn.settled, false, `the held turn ended at minute ${minute}: [${turn.frames.map((f) => f.event).join(', ')}]`)
      assert.equal(turn.named('error').length, 0, `no error by minute ${minute}`)
    }
    t.mock.timers.reset()
    rig.backend.release(job)
    await rig.ended(job)
    await turn.finished()

    assert.equal(turn.named('error').length, 0, 'no error frame')
    assert.equal(turn.replyText(), HELLO_BACK, 'answered after the reload')
  })
})

describe('flow:mgch-wait-failure-ahead (daemon half)', () => {
  it('MGCH-C-052.2 when a job ahead fails the held send keeps waiting and is answered after the reload', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-052.2', sharesGpu: true })
    const [failing, last] = await swapOutForJobs(rig, [{ failure: 'out of memory' }, {}])
    const conv = await rig.conversation()
    rig.script.next({ text: HELLO_BACK })
    const turn = rig.send(conv, { content: 'hello' })
    await waitingWithCount(turn, 2)

    await releaseToEnd(rig, failing)
    assert.equal((await jobSnapshot(rig, failing)).state, 'failed', 'precondition: the job ahead failed')
    await waitingWithCount(turn, 1)
    assert.equal(turn.named('error').length, 0, 'the failure ahead did not end the held turn')
    await releaseToEnd(rig, last)
    await turn.finished()

    assert.equal(turn.replyText(), HELLO_BACK)
    assert.equal(turn.named('error').length, 0)
  })
})

describe('flow:mgch-wait-reload-failure', () => {
  it("MGCH-C-053.1 a failed reload ends the held turn with the reload_failed error naming the model; the done job's part is unchanged in its own chat", async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-053.1', sharesGpu: true })
    const chatB = await rig.conversation({ title: 'chat B' })
    rig.backend.next({ holdBeforeStep: 0 })
    const forced = await sendForced(rig, chatB, { content: '/image a fox' })
    await rig.waitForAccepted(1)
    await rig.waitModelUnloaded()
    const chatA = await rig.conversation({ title: 'chat A' })
    const turn = rig.send(chatA, { content: 'hello' })
    await waitingWithCount(turn, 1)

    rig.engineControl({ failModels: [rig.modelFileName] })
    await releaseToEnd(rig, forced.jobId)
    const error = await turn.waitForEvent('error')

    assert.equal(error.data.message, chatText('mgen.error.reload_failed', { model: rig.modelName }))
    const part = onlyGenerationPart(await storedMessage(rig, chatB, forced.assistantMessageId))
    assert.deepEqual({ jobId: part.jobId, lastState: part.lastState, items: part.mediaItems.length }, { jobId: forced.jobId, lastState: 'done', items: 1 })
    assert.equal(rig.script.requests.length, 0, 'the model never answered')
  })
})

describe('flow:mgch-wait-stop', () => {
  /** The queue as the check compares it: each job's ID and state, in order. */
  async function queueStates(rig: ChatMediaRig): Promise<{ id: string; state: string }[]> {
    const queue = await rig.client.queue()
    return queue.body.jobs.map((j) => ({ id: j.id, state: j.state }))
  }

  async function heldThenStopped(rig: ChatMediaRig) {
    const jobs = await swapOutForJobs(rig, [{ holdBeforeStep: 1 }, {}])
    await rig.jobEvent(jobs[0], (data) => data.state === 'rendering', 'rendering')
    const conv = await rig.conversation()
    const turn = rig.send(conv, { content: 'hello' })
    const meta = await turn.waitForEvent('meta')
    const before = await queueStates(rig)
    assert.deepEqual(
      before.map((j) => j.state),
      ['rendering', 'queued'],
      'precondition: one job rendering and one queued',
    )
    await waitingWithCount(turn, 2)
    const stopped = await rig.stopTurn(conv, String(meta.data.assistantMessageId))
    assert.equal(stopped.body.stopped, true, `Stop stopped the held turn: ${JSON.stringify(stopped.body)}`)
    await turn.finished()
    return { jobs, turn, before, after: await queueStates(rig) }
  }

  it('MGCH-C-054.1 Stop on the held turn leaves the queue as it was and sends no cancel', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-054.1', sharesGpu: true })

    const { jobs, before, after } = await heldThenStopped(rig)

    assert.deepEqual(after, before, 'the same jobs in the same states')
    assert.deepEqual(rig.backend.interrupts, [], 'no cancel reached the backend')
    assert.ok(!rig.log.named('mgen.job').some((e) => jobs.includes(String(e.data.id)) && e.data.state === 'cancelled'), 'no job was cancelled')
  })

  it('MGCH-C-054.2 after Stop and the reload, the stopped held turn produced no reply text and the model got no request for it', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-054.2', sharesGpu: true })
    const { jobs, turn } = await heldThenStopped(rig)

    for (const job of jobs) await releaseToEnd(rig, job)
    await rig.waitModelLoaded()
    // Negative after the positive checkpoint (the model is loaded again): a held turn would run right after the reload.
    await delay(NO_REQUEST_WINDOW_MS)

    assert.equal(rig.script.requests.length, 0, 'the model received no request for the stopped message')
    assert.equal(turn.named('delta').length, 0, 'the turn produced no reply text')
  })
})
