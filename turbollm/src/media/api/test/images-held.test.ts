// checks.md contract:mgap-image-held-through-swap on the GPU rig (media/test/test-support/gpu-rig.ts): chat-model M
// loaded on the stand-in engine, test-backend sharing the GPU, the ComfyUI gate toggle on. An image request made while
// M unloads, or while the gate node holds the GPU, is answered 200 after its render with no engine_busy; the request
// of the queue's last job is answered at the job's end, while the queue phase still reads reloading and before M is
// loaded again (MGAP-C-030.2, MGAP-C-030.3, MGAP-C-104).
import assert from 'node:assert/strict'
import test from 'node:test'
import { GpuRig } from '../../test/test-support/gpu-rig'
import { ApiClient, queueSnapshot, until } from './test-support/jobs-api'

const SKIP_WINDOWS = process.platform === 'win32' && 'the stand-in engine is a POSIX shell wrapper'
const GENERATIONS = '/v1/images/generations'

test('MGAP-C-030.2 image requests made while M unloads and while the gate node holds the GPU are answered 200 with no engine_busy', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await GpuRig.boot(t, { criterion: 'MGAP-C-030.2', gate: true })
  await rig.loadModel(rig.models.M)
  const client = ApiClient.loopback(rig.daemon.origin)
  const releaseUnloads = rig.holdUnloads()
  const first = client.json('POST', GENERATIONS, { prompt: 'first' })
  await until(() => rig.unloads.length === 1 || first.isAnswered(), 'MGAP-C-030.2: the unload of M started')
  if (first.isAnswered()) assert.fail(`the first request is held while M unloads, but it answered ${(await first.answer).status} ${(await first.answer).text.slice(0, 300)}`)
  releaseUnloads()
  const firstAnswer = await first.answer
  assert.equal(firstAnswer.status, 200, `first answered ${firstAnswer.status} ${firstAnswer.text.slice(0, 300)}`)
  assert.ok(!firstAnswer.text.includes('engine_busy'), 'no engine_busy in the first answer')
  await rig.waitLoaded(rig.models.M)

  const acquired = await rig.gateAcquire()
  assert.equal(acquired.status < 300, true, `the gate acquire answered ${acquired.status}`)
  const gated = await client.json('POST', GENERATIONS, { prompt: 'during gate' }).answer
  assert.equal(gated.status, 200, `the gated request answered ${gated.status} ${gated.text.slice(0, 300)}`)
  assert.ok(!gated.text.includes('engine_busy') && gated.headers.get('x-should-retry') === null, 'no engine_busy refusal')
  await rig.gateRelease()
})

test('MGAP-C-030.3 the request of the last job is answered while the queue phase reads reloading, before M is loaded again', { skip: SKIP_WINDOWS }, async (t) => {
  const rig = await GpuRig.boot(t, { criterion: 'MGAP-C-030.3', gate: false })
  await rig.loadModel(rig.models.M)
  const client = ApiClient.loopback(rig.daemon.origin)
  rig.backend.next({ holdBeforeStep: 0 })
  const first = client.json('POST', GENERATIONS, { prompt: 'first' })
  await until(() => rig.backend.accepted.length === 1 || first.isAnswered(), 'MGAP-C-030.3: the first job reaches test-backend')
  if (first.isAnswered()) assert.fail(`the first request answered ${(await first.answer).status} ${(await first.answer).text.slice(0, 300)} before its render`)
  const last = client.json('POST', GENERATIONS, { prompt: 'last' })
  await until(async () => (await queueSnapshot(rig)).jobs.length === 2 || last.isAnswered(), 'MGAP-C-030.3: the last job is queued')
  rig.engine.control({ holdLoads: true })
  rig.backend.release(rig.backend.accepted[0].job.id)
  const lastAnswer = await last.answer
  const phase = (await queueSnapshot(rig)).phase
  const engine = rig.daemon.deps.manager.status()
  assert.equal(lastAnswer.status, 200, `last answered ${lastAnswer.status} ${lastAnswer.text.slice(0, 300)}`)
  assert.equal(phase, 'reloading', 'the queue phase still reads reloading when the last request is answered')
  assert.notEqual(engine.state, 'running', 'M is not loaded yet when the last request is answered')
  assert.equal((await first.answer).status, 200, 'the first request was answered too')
  rig.engine.control({ holdLoads: false })
  await rig.waitLoaded(rig.models.M)
})
