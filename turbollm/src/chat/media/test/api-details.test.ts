// flow:mgch-result-details (MGCH-C-038.1, MGCH-C-038.2), route half: Details is the new route
// `GET .../messages/:msgId/parts/:partId/details` (chat-media-routes.ts), read from the parent's job record, so the
// seed it shows is the one the job ran with and the ignored fields are the workflow's. The panel itself is the web
// helper's.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { readyNoNegativeEngine, TEXT_TO_IMAGE_DEFAULT_ID } from '../../../media/test/test-support/no-negative-workflow'
import { ChatMediaRig } from './test-support/chat-media-rig'
import { jobRecord, sendForced } from './test-support/forced-send'

/** A text to image workflow that does not read the negative prompt (the check's precondition): a manifest workflow
 *  given through the workflows manifest seam and made ready on comfy-stub (CHEF-C-070.3). */
const IGNORES_NEGATIVE_PROMPT = { id: TEXT_TO_IMAGE_DEFAULT_ID, name: 'mgch-no-negative', version: '3' } as const

describe('flow:mgch-result-details (route half)', () => {
  it('MGCH-C-038.1 Details of a job sent with an empty seed shows the seed the job record resolved', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'MGCH-C-038.1' })
    const conv = await rig.conversation()
    const forced = await sendForced(rig, conv, { content: 'fox', output: 'image' })
    await rig.ended(forced.jobId)
    await forced.turn.finished()
    const record = await jobRecord(rig, forced.jobId)
    assert.equal(record.requested.seed ?? null, null, 'precondition: no seed was requested')
    assert.equal(typeof record.resolved.seed, 'number', 'precondition: the record holds the resolved seed')

    const details = await rig.partDetails(conv, forced.assistantMessageId, forced.partId)

    assert.equal(details.status, 200, `Details answered ${details.status} ${JSON.stringify(details.body)}`)
    assert.deepEqual(
      { seed: details.body.seed, mode: details.body.mode, prompt: details.body.prompt },
      { seed: record.resolved.seed, mode: 'text_to_image', prompt: 'fox' },
    )
  })

  it('MGCH-C-038.2 Details lists the workflow name and version and negative_prompt among the ignored fields, as the job record does', async (t) => {
    const engine = await readyNoNegativeEngine(t, IGNORES_NEGATIVE_PROMPT)
    const rig = await ChatMediaRig.boot(t, {
      criterion: 'MGCH-C-038.2',
      backend: 'comfyui',
      comfyUrl: engine.stub.url,
      workflowManifest: engine.manifestPath,
      configure: (c) => {
        c.comfyui.gatePath = engine.install.gatePath
      },
    })
    const conv = await rig.conversation()
    const forced = await sendForced(rig, conv, { content: 'fox', output: 'image', negative_prompt: 'blurry' })
    await rig.ended(forced.jobId)
    await forced.turn.finished()
    const record = await jobRecord(rig, forced.jobId)
    assert.ok(record.ignored_fields.includes('negative_prompt'), `precondition: the record ignores the negative prompt: ${JSON.stringify(record.ignored_fields)}`)

    const details = await rig.partDetails(conv, forced.assistantMessageId, forced.partId)

    assert.equal(details.status, 200, `Details answered ${details.status} ${JSON.stringify(details.body)}`)
    assert.deepEqual(details.body.workflow, { id: IGNORES_NEGATIVE_PROMPT.id, name: IGNORES_NEGATIVE_PROMPT.name, version: IGNORES_NEGATIVE_PROMPT.version })
    assert.deepEqual(details.body.ignored_fields, record.ignored_fields)
    assert.deepEqual(
      { negative_prompt: details.body.negative_prompt, size: details.body.size, steps: details.body.steps },
      { negative_prompt: 'blurry', size: { width: record.resolved.width, height: record.resolved.height }, steps: record.resolved.steps },
      'it also shows the negative prompt, the resolved size and steps',
    )
  })
})
