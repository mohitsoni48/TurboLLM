// characterisation: flow:chef-manifest-ignored-field, the Details half (CHEF-C-070.4, CHEF-C-107). A forced send's job ran
// on a manifest workflow that leaves negative prompt unmapped (given through the workflows manifest seam and made ready
// on comfy-stub); the Details read of its generation part answers the job record as MGCH-C-038.3 sets it, `{job, media}`,
// with that job listing `negative_prompt` among its ignored fields and naming the workflow and its version, equal to the
// job status read field for field. Replaces the CHEF-C-070.2 check, which read a flattened `workflow` and
// `ignored_fields`. The panel half (Details shows the ignored field and the workflow name and version from that answer)
// is web/src/media/chat/chef-workflow-details.characterisation.test.tsx. Passes on the base, where CHEF-C-107 is in.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { NO_NEGATIVE, readyNoNegativeEngine } from '../../media/test/test-support/no-negative-workflow'
import { ChatMediaRig } from '../media/test/test-support/chat-media-rig'
import { jobRecord, sendForced } from '../media/test/test-support/forced-send'

/** The job record fields the Details answer's `job` equals (MGCH-C-038.3). */
const JOB_FIELDS = ['id', 'mode', 'requested', 'resolved', 'workflow', 'ignored_fields'] as const

describe('flow:chef-manifest-ignored-field, Details (characterisation)', () => {
  it("CHEF-C-070.4 the Details read of that job's generation part answers the job record listing negative_prompt as ignored and naming the workflow and its version", async (t) => {
    const engine = await readyNoNegativeEngine(t)
    const rig = await ChatMediaRig.boot(t, {
      criterion: 'CHEF-C-070.4',
      backend: 'comfyui',
      comfyUrl: engine.stub.url,
      workflowManifest: engine.manifestPath,
      configure: (c) => {
        c.comfyui.gatePath = engine.install.gatePath
      },
    })
    const conv = await rig.conversation()
    const forced = await sendForced(rig, conv, { content: '/image a fox', negative_prompt: 'blur', requestKey: 'n1' })
    const end = await rig.ended(forced.jobId)
    await forced.turn.finished()
    assert.equal(end.data.state, 'done', `precondition: the job ended done ${JSON.stringify(end.data).slice(0, 300)}`)
    const record = (await jobRecord(rig, forced.jobId)) as unknown as Record<string, unknown>

    const details = await rig.partDetails(conv, forced.assistantMessageId, forced.partId)

    assert.equal(details.status, 200, `Details answered ${details.status} ${JSON.stringify(details.body)}`)
    assert.deepEqual(Object.keys(details.body).sort(), ['job', 'media'], 'the MGCH-C-038.3 answer, nothing flattened beside it')
    const job = details.body.job as Record<string, unknown>
    assert.deepEqual(pick(job), pick(record), 'the job equals the job status read field for field')
    assert.ok((job.ignored_fields as string[]).includes('negative_prompt'), `negative_prompt among the ignored fields: ${JSON.stringify(job.ignored_fields)}`)
    const workflow = job.workflow as { name?: string; version?: string | number }
    assert.deepEqual({ name: workflow.name, version: String(workflow.version) }, { name: NO_NEGATIVE.name, version: String(NO_NEGATIVE.version) })
  })
})

function pick(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(JOB_FIELDS.map((field) => [field, record[field]]))
}
