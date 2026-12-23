// contract:chef-unmapped-recorded, the chat half (CHEF-C-070.2, CHEF-C-107): Details of a forced send's generation part
// lists the ignored field and the workflow, as MGCH-C-038.2 requires, when the job ran on a manifest workflow that
// leaves negative prompt unmapped (given through the workflows manifest seam and made ready on comfy-stub) in place of
// the boot-time workflow list. Characterisation: passes on the base and after the list is removed.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { NO_NEGATIVE, readyNoNegativeEngine } from '../../media/test/test-support/no-negative-workflow'
import { ChatMediaRig } from '../media/test/test-support/chat-media-rig'
import { jobRecord, sendForced } from '../media/test/test-support/forced-send'

describe('contract:chef-unmapped-recorded, Details (characterisation)', () => {
  it("CHEF-C-070.2 Details of that job's generation part lists the ignored field and the workflow, as MGCH-C-038.2 requires", async (t) => {
    const engine = await readyNoNegativeEngine(t)
    const rig = await ChatMediaRig.boot(t, {
      criterion: 'CHEF-C-070.2',
      backend: 'comfyui',
      comfyUrl: engine.stub.url,
      workflowManifest: engine.manifestPath,
      configure: (c) => {
        c.comfyui.gatePath = engine.install.gatePath
      },
    })
    const conv = await rig.conversation()
    const forced = await sendForced(rig, conv, { content: '/image a fox', negative_prompt: 'smudged watercolour', requestKey: 'n1' })
    const end = await rig.ended(forced.jobId)
    await forced.turn.finished()
    assert.equal(end.data.state, 'done', `the job ended ${JSON.stringify(end.data).slice(0, 300)}`)
    assert.equal(engine.stub.prompts.length, 1, 'comfy-stub ran the job')
    const record = await jobRecord(rig, forced.jobId)

    const details = await rig.partDetails(conv, forced.assistantMessageId, forced.partId)

    assert.equal(details.status, 200, `Details answered ${details.status} ${JSON.stringify(details.body)}`)
    const workflow = details.body.workflow as { name?: string; version?: string } | undefined
    assert.deepEqual({ name: workflow?.name, version: workflow?.version }, { name: NO_NEGATIVE.name, version: String(NO_NEGATIVE.version) })
    assert.ok((details.body.ignored_fields as string[]).includes('negative_prompt'), `Details lists negative_prompt as ignored: ${JSON.stringify(details.body.ignored_fields)}`)
    assert.deepEqual(details.body.ignored_fields, record.ignored_fields, 'as the job record does')
  })
})
