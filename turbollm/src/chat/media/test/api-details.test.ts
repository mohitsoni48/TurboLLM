// flow:mgch-result-details (MGCH-C-038.1, MGCH-C-038.2) and contract:mgch-details-shape (MGCH-C-038.3, MGCH-C-038.4),
// route half: Details is `GET .../messages/:msgId/parts/:partId/details` (chat-media-routes.ts) and answers the part's
// job record and media records, `{ job, media }`, never a flattened summary (vector `mgch_details_answer/da-001`,
// `da-002`). The job record is the parent's status read's, the media records are the parent's media read's
// (MGCH-R20-SF-1: `media_type`, as GET /api/v1/media/:id answers). By the owner's decision on MGCH-R20-SB-8 the route
// applies the permission of the parent's job read and never answers the credential or the request key. The real web
// client reads this route in web/e2e/mgch/ (contract:mgch-details-shape, browser half).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { JobRecord } from '../../../media/test/test-support/contract-client'
import { readyNoNegativeEngine, TEXT_TO_IMAGE_DEFAULT_ID } from '../../../media/test/test-support/no-negative-workflow'
import { ChatMediaRig, type JsonAnswer, REMOTE_CHAT_GRANT, REMOTE_MEDIA_GRANT, type Sender } from './test-support/chat-media-rig'
import { type AcceptedForcedSend, jobRecord, sendForced } from './test-support/forced-send'
import { videoRender } from './test-support/tool-flow'

/** A text to image workflow that does not read the negative prompt (the check's precondition): a manifest workflow
 *  given through the workflows manifest seam and made ready on comfy-stub (CHEF-C-070.3). */
const IGNORES_NEGATIVE_PROMPT = { id: TEXT_TO_IMAGE_DEFAULT_ID, name: 'mgch-no-negative', version: '3' } as const

/** The job record fields the Details answer must equal, field for field (checks.md contract:mgch-details-shape). */
const SHARED_JOB_FIELDS = ['id', 'mode', 'requested', 'resolved', 'workflow', 'ignored_fields'] as const

/** What the Details answer must never hold, at any depth (MGCH-R20-SB-8). */
const NEVER_ANSWERED = ['credential', 'request_key'] as const

interface DetailsAnswer {
  job: Record<string, unknown>
  media: Record<string, unknown>[]
}

async function details(rig: ChatMediaRig, conv: string, forced: AcceptedForcedSend, sender: Sender = {}): Promise<JsonAnswer> {
  const path = `/api/v1/conversations/${encodeURIComponent(conv)}/messages/${encodeURIComponent(forced.assistantMessageId)}/parts/${encodeURIComponent(forced.partId)}/details`
  return rig.json('GET', path, undefined, sender)
}

/** The answer, asserted to be `{ job, media }` and nothing flattened beside them. */
function detailsAnswer(answer: JsonAnswer, criterion: string): DetailsAnswer {
  assert.equal(answer.status, 200, `${criterion}: Details answered ${answer.status} ${JSON.stringify(answer.body)}`)
  assert.deepEqual(Object.keys(answer.body).sort(), ['job', 'media'], `${criterion}: Details answers exactly { job, media }: ${JSON.stringify(answer.body)}`)
  const { job, media } = answer.body as unknown as DetailsAnswer
  assert.ok(job !== null && typeof job === 'object', `${criterion}: job is a record`)
  assert.ok(Array.isArray(media), `${criterion}: media is a list`)
  return { job, media }
}

function sharedFields(record: Record<string, unknown> | JobRecord): Record<string, unknown> {
  return Object.fromEntries(SHARED_JOB_FIELDS.map((field) => [field, (record as Record<string, unknown>)[field]]))
}

function keysAnywhere(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) keysAnywhere(item, found)
  else if (value !== null && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      found.add(key)
      keysAnywhere(inner, found)
    }
  }
  return found
}

/** The parent's media read of each of `ids`, as GET /api/v1/media/:id answers it. */
async function mediaReads(rig: ChatMediaRig, ids: string[]): Promise<Record<string, unknown>[]> {
  const reads: Record<string, unknown>[] = []
  for (const id of ids) {
    const read = await rig.client.mediaRead(id)
    assert.equal(read.status, 200, `the parent's media read of ${id} answered ${read.status}`)
    reads.push(read.body as unknown as Record<string, unknown>)
  }
  return reads
}

async function doneForced(rig: ChatMediaRig, conv: string, body: Record<string, unknown>): Promise<{ forced: AcceptedForcedSend; record: JobRecord }> {
  const forced = await sendForced(rig, conv, body)
  const end = await rig.ended(forced.jobId)
  assert.equal(end.data.state, 'done', `precondition: the forced job ends done: ${JSON.stringify(end.data)}`)
  await forced.turn.finished()
  return { forced, record: await jobRecord(rig, forced.jobId) }
}

describe('flow:mgch-result-details (route half)', () => {
  it('MGCH-C-038.1 Details of a job sent with an empty seed answers the job record holding the seed it resolved', async (t) => {
    const criterion = 'MGCH-C-038.1'
    const rig = await ChatMediaRig.boot(t, { criterion })
    const conv = await rig.conversation()
    const { forced, record } = await doneForced(rig, conv, { content: 'fox', output: 'image' })
    assert.equal(record.requested.seed ?? null, null, 'precondition: no seed was requested')
    assert.equal(typeof record.resolved.seed, 'number', 'precondition: the record holds the resolved seed')

    const { job } = detailsAnswer(await details(rig, conv, forced), criterion)

    assert.deepEqual(
      { seed: (job.resolved as Record<string, unknown> | undefined)?.seed, mode: job.mode, prompt: (job.requested as Record<string, unknown> | undefined)?.prompt },
      { seed: record.resolved.seed, mode: 'text_to_image', prompt: 'fox' },
    )
  })

  it('MGCH-C-038.2 Details answers the workflow name and version and negative_prompt among the ignored fields, as the job record does', async (t) => {
    const criterion = 'MGCH-C-038.2'
    const engine = await readyNoNegativeEngine(t, IGNORES_NEGATIVE_PROMPT)
    const rig = await ChatMediaRig.boot(t, {
      criterion,
      backend: 'comfyui',
      comfyUrl: engine.stub.url,
      workflowManifest: engine.manifestPath,
      configure: (c) => {
        c.comfyui.gatePath = engine.install.gatePath
      },
    })
    const conv = await rig.conversation()
    const { forced, record } = await doneForced(rig, conv, { content: 'fox', output: 'image', negative_prompt: 'blurry' })
    assert.ok(record.ignored_fields.includes('negative_prompt'), `precondition: the record ignores the negative prompt: ${JSON.stringify(record.ignored_fields)}`)

    const { job } = detailsAnswer(await details(rig, conv, forced), criterion)

    assert.deepEqual(job.workflow, record.workflow)
    assert.deepEqual(job.ignored_fields, record.ignored_fields)
    assert.equal((job.requested as Record<string, unknown> | undefined)?.negative_prompt, 'blurry', 'it also answers the negative prompt')
  })
})

describe('contract:mgch-details-shape (route half)', () => {
  it('MGCH-C-038.3 vector:mgch_details_answer/da-001 Details of a done image part answers { job, media }: the job equal to the parent status read field for field and the media equal to the parent media read', async (t) => {
    const criterion = 'MGCH-C-038.3'
    const rig = await ChatMediaRig.boot(t, { criterion })
    const conv = await rig.conversation()
    const { forced, record } = await doneForced(rig, conv, { content: 'a red fox', output: 'image', negative_prompt: 'blurry', steps: 20 })

    const { job, media } = detailsAnswer(await details(rig, conv, forced), criterion)

    assert.deepEqual(sharedFields(job), sharedFields(record), `${criterion}: the job record`)
    assert.deepEqual(media, await mediaReads(rig, record.media_ids), `${criterion}: the media records equal the parent's media read`)
  })

  it('MGCH-C-038.4 vector:mgch_details_answer/da-002 Details of a done video part answers the length in the job record and the item\'s duration in its media record', async (t) => {
    const criterion = 'MGCH-C-038.4'
    const rig = await ChatMediaRig.boot(t, { criterion })
    rig.backend.next(videoRender())
    const conv = await rig.conversation()
    const { forced, record } = await doneForced(rig, conv, { content: 'waves', output: 'video', length_s: 2 })

    const { job, media } = detailsAnswer(await details(rig, conv, forced), criterion)

    assert.deepEqual(sharedFields(job), sharedFields(record), `${criterion}: the job record`)
    const reads = await mediaReads(rig, record.media_ids)
    assert.deepEqual(media, reads, `${criterion}: the media records equal the parent's media read`)
    assert.equal(typeof (media[0] as Record<string, unknown> | undefined)?.duration_s, 'number', `${criterion}: the video's media record holds its duration`)
  })

  it('MGCH-C-038.3 (MGCH-R20-SB-8) the Details answer never holds the credential or the request key', async (t) => {
    const criterion = 'MGCH-C-038.3 SB-8 fields'
    const rig = await ChatMediaRig.boot(t, { criterion })
    const conv = await rig.conversation()
    const { forced, record } = await doneForced(rig, conv, { content: 'a red fox', output: 'image', requestKey: 'mgch-sb8-request-key' })
    assert.ok('credential' in record && typeof record.request_key === 'string' && record.request_key !== '', `${criterion}: precondition, the parent's record holds a credential and a request key: ${JSON.stringify(record)}`)

    const answer = await details(rig, conv, forced)
    // The guard is on the { job, media } answer: a job record passed through whole would carry both fields.
    detailsAnswer(answer, criterion)

    const present = NEVER_ANSWERED.filter((key) => keysAnywhere(answer.body).has(key))
    assert.deepEqual(present, [], `${criterion}: Details answers ${present.join(' and ')}: ${JSON.stringify(answer.body)}`)
    assert.ok(!JSON.stringify(answer.body).includes(String(record.request_key)), `${criterion}: the request key's value is not in the answer`)
  })

  it('MGCH-C-038.3 (MGCH-R20-SB-8) a remote credential without media:generate gets from Details what the parent job read gives it, and no job record', async (t) => {
    const criterion = 'MGCH-C-038.3 SB-8 permission'
    const rig = await ChatMediaRig.boot(t, { criterion })
    const conv = await rig.conversation()
    const { forced } = await doneForced(rig, conv, { content: 'a red fox', output: 'image' })
    const caller = rig.remote(REMOTE_CHAT_GRANT)
    const parent = await rig.json('GET', `/api/v1/media-generation/jobs/${encodeURIComponent(forced.jobId)}`, undefined, { caller })
    assert.equal(parent.status, 403, `${criterion}: precondition, the parent's job read refuses this credential: ${parent.status} ${JSON.stringify(parent.body)}`)

    const answer = await details(rig, conv, forced, { caller })

    assert.equal(answer.status, parent.status, `${criterion}: Details answered ${answer.status} ${JSON.stringify(answer.body)}`)
    assert.ok(!('job' in answer.body), `${criterion}: the refusal holds no job record`)
  })

  it('MGCH-C-038.3 (MGCH-R20-SB-8) a remote credential with media:generate gets from Details the same status the parent job read gives it', async (t) => {
    const criterion = 'MGCH-C-038.3 SB-8 same status'
    const rig = await ChatMediaRig.boot(t, { criterion })
    const conv = await rig.conversation()
    const { forced } = await doneForced(rig, conv, { content: 'a red fox', output: 'image' })
    const caller = rig.remote(REMOTE_MEDIA_GRANT)
    const parent = await rig.json('GET', `/api/v1/media-generation/jobs/${encodeURIComponent(forced.jobId)}`, undefined, { caller })

    const answer = await details(rig, conv, forced, { caller })

    assert.equal(answer.status, parent.status, `${criterion}: the parent read answered ${parent.status}, Details ${answer.status} ${JSON.stringify(answer.body)}`)
    if (parent.status === 200) detailsAnswer(answer, criterion)
    else assert.ok(!('job' in answer.body), `${criterion}: the refusal holds no job record`)
  })
})
