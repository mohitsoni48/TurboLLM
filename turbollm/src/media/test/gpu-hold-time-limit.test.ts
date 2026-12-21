// measure:mgen-hold-without-time-limit (MGEN-C-031.5): a request held for longer than any client or engine timeout
// this feature could set. The hour passes on the media clock (ManualClock) and on mocked timers; the render sends a
// progress event every 5 s of that time, so the gate's lease backstop is renewed and never fires.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { eventually, GpuRig } from './test-support/gpu-rig'
import { assertChatHeld, assertHeld } from './test-support/gpu-requests'
import { STAND_IN_REPLY } from './test-support/gpu-stand-in'
import { ManualClock } from './test-support/media-daemon'

const SKIP_WINDOWS = process.platform === 'win32' && 'the stand-in engine is a POSIX shell wrapper'
const STEP_MS = 5_000
const MINUTE_MS = 60_000
const HELD_MINUTES = 65

test('MGEN-C-031.5 a request held for over an hour is still held, not refused, and is answered after the reload', { skip: SKIP_WINDOWS }, async (t) => {
  const clock = new ManualClock()
  const rig = await GpuRig.boot(t, { criterion: 'MGEN-C-031.5', clock })
  await rig.loadModel(rig.models.M)
  const steps = (HELD_MINUTES * MINUTE_MS) / STEP_MS
  const job = await rig.submit('a 65 minute render', { stepsPerPass: steps, previews: 0, holdBeforeStep: 0 })
  await rig.stage(job, 'rendering')
  const turn = rig.chatTurn()
  const request = rig.modelRequest(rig.models.M)
  await assertChatHeld(turn, 'MGEN-C-031.5 chat_turn')
  await assertHeld(request, rig.settleStarts(), 'MGEN-C-031.5 model_request')
  const progress = () => rig.backend.emitted.filter((e) => e.jobId === job && e.type === 'progress').length

  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  for (let step = 1; step <= steps; step++) {
    clock.advance(STEP_MS)
    t.mock.timers.tick(STEP_MS)
    rig.backend.release(job, step)
    await eventually(() => progress() >= step, `MGEN-C-031.5: progress step ${step}`)
    if ((step * STEP_MS) % MINUTE_MS !== 0) continue
    const minute = (step * STEP_MS) / MINUTE_MS
    const wait = await rig.daemon.client.modelWait()
    assert.equal(turn.settled, false, `MGEN-C-031.5: the chat turn ended at minute ${minute}: ${turn.describe()}`)
    assert.equal(request.settled, false, `MGEN-C-031.5: the model request ended at minute ${minute}: ${request.describe()}`)
    assert.equal(wait.body.reads, 'mgen.chat.waiting_for_media', `MGEN-C-031.5: model wait at minute ${minute}: ${JSON.stringify(wait.body)}`)
  }
  t.mock.timers.reset()
  rig.backend.release(job)
  await rig.ended(job)
  await rig.waitLoaded(rig.models.M)

  const answered = await turn.result
  assert.ok(answered.ok && answered.value.reply === STAND_IN_REPLY, `MGEN-C-031.5: ${turn.describe()}`)
  const routed = await request.result
  assert.ok(routed.ok && 'target' in routed.value, `MGEN-C-031.5: ${request.describe()}`)
})
