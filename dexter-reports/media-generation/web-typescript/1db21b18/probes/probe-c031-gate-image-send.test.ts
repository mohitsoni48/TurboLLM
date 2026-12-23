// QA probe (not a project test): MGEN-C-031.6 / 031.7 during a gate-only hold. A chat turn carrying one image, naming
// the unloaded model M and naming another model X, through the daemon's own chat route; a plain text turn as control.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GpuRig } from '../../../../../turbollm/src/media/test/test-support/gpu-rig'

const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

test('probe: chat turns with an image during a gate-only hold', async (t) => {
  const rig = await GpuRig.boot(t, { criterion: 'QA-probe-C-031.6', gate: true })
  await rig.loadModel(rig.models.M)
  await (await rig.gateAcquire()).text()
  await rig.waitUnloaded()
  const send = async (body: Record<string, unknown>) => {
    const conv = rig.daemon.deps.db.createConversation({ title: 'probe' })
    const ac = new AbortController()
    const res = await fetch(`${rig.daemon.origin}/api/v1/conversations/${conv.id}/messages`, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream' }, body: JSON.stringify(body), signal: ac.signal,
    })
    const ct = res.headers.get('content-type') ?? ''
    const text = ct.includes('text/event-stream') ? '' : await res.text()
    ac.abort()
    return { status: res.status, ct, text: text.slice(0, 300) }
  }
  const control = await send({ content: 'hello', model: rig.models.M.key })
  const imageM = await send({ content: 'what is this', images: [PNG_1X1], model: rig.models.M.key })
  const imageX = await send({ content: 'what is this', images: [PNG_1X1], model: rig.models.X.key })
  console.log('PROBE gate control (text, M):', JSON.stringify(control))
  console.log('PROBE gate image send (M):', JSON.stringify(imageM))
  console.log('PROBE gate image send (X):', JSON.stringify(imageX))
  await rig.gateRelease()
  assert.ok(control.ct.includes('text/event-stream'), 'control held')
  assert.ok(imageM.ct.includes('text/event-stream'), `image send for M not held: ${JSON.stringify(imageM)}`)
  assert.ok(imageX.ct.includes('text/event-stream'), `image send for X not held: ${JSON.stringify(imageX)}`)
})
