// QA probe (not a project test): MGEN-C-031.1 says a chat request made during a swap is held. This sends a chat turn
// carrying one image through the daemon's own chat route while the model is swapped out for a render, and records the
// answer. A plain text turn is sent as the control.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GpuRig } from '../../../../../turbollm/src/media/test/test-support/gpu-rig'

const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

test('probe: chat turn with an image during a swap', async (t) => {
  const rig = await GpuRig.boot(t, { criterion: 'QA-probe-C-031.1' })
  await rig.loadModel(rig.models.M)
  const job = await rig.submit('job 1', { holdBeforeStep: 0 })
  await rig.stage(job, 'rendering')
  const origin = rig.daemon.origin
  const send = async (body: Record<string, unknown>) => {
    const conv = rig.daemon.deps.db.createConversation({ title: 'probe' })
    const ac = new AbortController()
    const res = await fetch(`${origin}/api/v1/conversations/${conv.id}/messages`, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream' }, body: JSON.stringify(body), signal: ac.signal,
    })
    const ct = res.headers.get('content-type') ?? ''
    let text = ''
    if (!ct.includes('text/event-stream')) text = await res.text()
    ac.abort()
    return { status: res.status, ct, text: text.slice(0, 300) }
  }
  const control = await send({ content: 'hello' })
  const image = await send({ content: 'what is this', images: [PNG_1X1] })
  console.log('PROBE control (text):', JSON.stringify(control))
  console.log('PROBE image send:', JSON.stringify(image))
  rig.backend.release(job)
  await rig.ended(job)
  assert.ok(control.ct.includes('text/event-stream'), 'control: plain text turn is held as an open stream')
  assert.ok(image.ct.includes('text/event-stream'), `image send during the swap was not held: ${JSON.stringify(image)}`)
})
