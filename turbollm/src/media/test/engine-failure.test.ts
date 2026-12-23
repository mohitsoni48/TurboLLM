// flow:chef-engine-failures (chat-engine-fixes CHEF-C-061 to CHEF-C-063, CHEF-C-106, vector chef_engine_failure): a
// refused input upload is a refusal naming the upload and its status; an upload whose prompt never ran is deleted
// (a failed delete logged); a refusal's reason names the engine's error type and node IDs and no request value; any
// other error is backend_failed and logged. The faults come from the comfy fault front; the prompt deadline is the
// test build's, through the plan's `comfyDeadlines` boot seam (section 3.8), so a base daemon, which keeps its own
// deadlines, does not end the job within the wait.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { captureDaemonLog } from './test-support/jobs-capture'
import { deleteAsked, endOf, engineRig, imageToImage } from './test-support/engine-failure'
import { judgeRefusalReason } from './test-support/refusal-reason-judge'
import { textToImage } from './test-support/media-daemon'

const PROMPT_TEXT = 'a red fox in snow'

/** Every case ends well within this, red or green; a base daemon waiting on its own deadlines is cut off here. */
const CASE_TIMEOUT = { timeout: 60_000 }

describe('flow:chef-engine-failures', CASE_TIMEOUT, () => {
  it('CHEF-C-061.1 an engine answering 400 to the input upload ends the job backend_failed, whose reason names the upload and 400 (ef-003)', async (t) => {
    const rig = await engineRig(t)
    rig.front.fault({ path: '/upload/image', answer: { status: 400, body: { error: 'bad image' } } })
    const { body, image } = imageToImage()
    const end = await endOf(rig, body, image)
    assert.equal(end.category, 'backend_failed')
    assert.match(end.reason ?? '', /upload/i)
    assert.match(end.reason ?? '', /\b400\b/)
  })

  it('CHEF-C-061 a refused upload is never backend_unreachable, whatever its status (ef-010)', async (t) => {
    const rig = await engineRig(t)
    rig.front.fault({ path: '/upload/image', answer: { status: 500, body: { error: 'server' } } })
    const { body, image } = imageToImage()
    const end = await endOf(rig, body, image)
    assert.equal(end.category, 'backend_failed')
    assert.match(end.reason ?? '', /\b500\b/)
  })

  it('CHEF-C-062.1 with the upload accepted and the prompt left unanswered past its deadline, the job fails backend_unreachable and the engine is asked to delete the upload (ef-004)', async (t) => {
    const rig = await engineRig(t)
    rig.front.fault({ path: '/prompt', hang: true })
    const { body, image } = imageToImage()
    const end = await endOf(rig, body, image)
    assert.equal(end.category, 'backend_unreachable')
    await deleteAsked(rig)
  })

  it('CHEF-C-062.2 when that delete also fails, the daemon log names the upload and the job still ends backend_unreachable (ef-005)', async (t) => {
    const rig = await engineRig(t)
    rig.front.fault({ path: '/prompt', hang: true }).fault({ path: '/turbollm/input/delete', answer: { status: 500, body: { error: 'disk' } } })
    const { body, image } = imageToImage()
    const log = captureDaemonLog()
    let end: { category?: string }
    try {
      end = await endOf(rig, body, image)
      await deleteAsked(rig)
      await new Promise((resolve) => setTimeout(resolve, 200))
    } finally {
      log.restore()
    }
    assert.equal(end.category, 'backend_unreachable')
    const uploaded = rig.stub.inputFiles.keys().next().value ?? '<none>'
    assert.ok(log.lines.some((line) => line.includes(uploaded)), `a daemon log line names upload ${uploaded}`)
  })

  it('CHEF-C-062 no connection for the prompt after the upload: backend_unreachable and the upload deleted (ef-006)', async (t) => {
    const rig = await engineRig(t)
    rig.front.fault({ path: '/prompt', hang: true })
    const { body, image } = imageToImage()
    const ended = endOf(rig, body, image)
    await waitForPath(rig, '/prompt')
    await rig.front.stop()
    await rig.front.start()
    const end = await ended
    assert.equal(end.category, 'backend_unreachable')
    await deleteAsked(rig)
  })

  it('CHEF-C-063.1 a refusal whose node error carries the prompt text gives a reason naming the error type and that node ID, without the prompt text', async (t) => {
    const rig = await engineRig(t)
    const refusal = {
      error: { type: 'prompt_outputs_failed_validation', message: 'Prompt outputs failed validation' },
      node_errors: { '6': { errors: [{ type: 'value_not_valid', message: 'bad text', details: `text '${PROMPT_TEXT}'` }], class_type: 'CLIPTextEncode', inputs: { text: PROMPT_TEXT } } },
    }
    rig.front.fault({ path: '/prompt', answer: { status: 400, body: refusal } })
    const end = await endOf(rig, textToImage(PROMPT_TEXT))
    assert.equal(end.category, 'backend_failed')
    assert.deepEqual(judgeRefusalReason({ error_type: 'prompt_outputs_failed_validation', node_ids: ['6'] }, [PROMPT_TEXT], end.reason ?? ''), { verdict: 'pass', violations: [] }, end.reason)
  })

  it('CHEF-C-063.2 an error of neither kind thrown while handing a job to the engine fails it backend_failed and logs the error with its stack (ef-007)', async (t) => {
    const rig = await engineRig(t)
    rig.front.fault({ path: '/prompt', answer: { status: 200, body: 'not json at all' } })
    const log = captureDaemonLog()
    let end: { category?: string }
    try {
      end = await endOf(rig, textToImage('a fox'))
    } finally {
      log.restore()
    }
    assert.equal(end.category, 'backend_failed')
    assert.ok(log.lines.some((line) => /\n\s+at /.test(line)), 'the error is logged with its stack')
  })

  it('CHEF-C-106 a prompt answered with no prompt ID is a refusal: backend_failed and the upload deleted (ef-008)', async (t) => {
    const rig = await engineRig(t)
    rig.front.fault({ path: '/prompt', answer: { status: 200, body: {} } })
    const { body, image } = imageToImage()
    const end = await endOf(rig, body, image)
    assert.equal(end.category, 'backend_failed')
    await deleteAsked(rig)
  })
})

async function waitForPath(rig: { front: { seen: { path: string }[] } }, path: string): Promise<void> {
  const started = Date.now()
  while (!rig.front.seen.some((r) => r.path === path)) {
    if (Date.now() - started > 10_000) throw new Error(`${path} was never asked`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}
