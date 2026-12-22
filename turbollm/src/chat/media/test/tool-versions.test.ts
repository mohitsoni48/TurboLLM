// The model half of flow:mgch-regenerate (MGCH-C-080.3) and the parked-tool-reply half of flow:mgch-fork-unfinished
// (MGCH-C-082.6): regenerating a model reply that called generate_image makes new jobs owned by the new version and
// leaves the earlier media alone; forking a reply parked on its job copies the part, which follows the job, and never
// resumes the model for the fork.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ChatMediaRig } from './test-support/chat-media-rig'
import {
  FEATURE_DEADLINE_MS,
  GENERATE_IMAGE,
  generateInChat,
  generationParts,
  jobMediaIds,
  jobRecord,
  partJob,
  scriptToolTurn,
  sendToolTurn,
  turnMeta,
} from './test-support/tool-flow'

test('MGCH-C-080.3 regenerating a model reply that called generate_image submits a job owned by the new version and leaves the earlier item unchanged', async (t) => {
  const criterion = 'MGCH-C-080.3'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  const b = await rig.conversation()
  const m2 = await generateInChat(rig, b, { call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: 'call_m2' })
  const recordBefore = (await rig.client.mediaRead(m2.mediaId)).body
  const bytesBefore = (await rig.client.mediaFile(m2.mediaId)).bytes

  scriptToolTurn(rig, { call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: 'call_regenerated', after: 'Again.' })
  const regenerated = rig.continueTurn(b, { regenerate: true, messageId: m2.replyId })
  const { assistantMessageId } = await turnMeta(regenerated)
  assert.notEqual(assistantMessageId, m2.replyId, `${criterion}: precondition, Regenerate writes a new version`)
  const jobId = await partJob(regenerated, criterion)
  await rig.ended(jobId)
  await regenerated.finished()

  assert.notEqual(jobId, m2.jobId, `${criterion}: a new job`)
  assert.deepEqual((await jobRecord(rig, jobId)).origin, { kind: 'chat', conversation: b, message: assistantMessageId }, `${criterion}: the new job's origin is the new version`)
  const after = await rig.client.mediaRead(m2.mediaId)
  assert.equal(after.status, 200, `${criterion}: the earlier item is still readable`)
  assert.deepEqual(after.body, recordBefore, `${criterion}: the earlier item's record is unchanged`)
  assert.ok((await rig.client.mediaFile(m2.mediaId)).bytes.equals(bytesBefore), `${criterion}: the earlier item's bytes are unchanged`)
  const listed = await rig.client.listAllPages()
  assert.ok(listed.flat().includes(m2.mediaId), `${criterion}: the earlier item is still listed`)
})

test('MGCH-C-082.6 Fork from here on a tool reply parked on its job is created, its copied part follows the job, the model is never asked for the fork, and the source continues', async (t) => {
  const criterion = 'MGCH-C-082.6'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  rig.backend.next({ holdBeforeStep: 0 })
  const v = await rig.conversation()
  const turn = sendToolTurn(rig, v, 'draw a fox', { before: 'Here:', call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: 'call_v', after: 'Done.' })
  const { assistantMessageId } = await turnMeta(turn)
  const jobId = await partJob(turn, criterion)
  await rig.jobEvent(jobId, (data) => data.state === 'rendering', 'rendering', FEATURE_DEADLINE_MS)

  const fork = await rig.fork(v, assistantMessageId)
  assert.equal(fork.status, 201, `${criterion}: the fork is created while V is parked: ${fork.status} ${JSON.stringify(fork.body)}`)
  const f = String(fork.body.id)
  const copiedReply = (await rig.messages(f, 'assistant')).at(-1)
  assert.ok(copiedReply, `${criterion}: the fork holds the copied reply`)
  const copied = await generationParts(rig, f, copiedReply.id, criterion)
  assert.deepEqual(copied.map((p) => ({ jobId: p.jobId, kind: p.kind })), [{ jobId, kind: 'reference' }], `${criterion}: the fork's part references V's job`)

  rig.backend.release(jobId)
  await rig.ended(jobId)
  await turn.finished()
  assert.match(turn.replyText(), /Done\.$/, `${criterion}: V continues with "Done."`)
  assert.equal(rig.script.requests.length, 2, `${criterion}: the model was asked only for V's resume, never for the fork`)

  const [mediaId] = await jobMediaIds(rig, jobId)
  const forkReply = (await rig.messages(f, 'assistant')).at(-1)
  assert.ok(forkReply, `${criterion}: the fork still holds its reply`)
  const shown = (forkReply.parts ?? []).filter((p) => p.jobId === jobId)
  assert.deepEqual(shown.map((p) => ({ type: p.type, mediaId: p.mediaId })), [{ type: 'image', mediaId }], `${criterion}: the fork's copied part follows the job to its image`)
  assert.ok(!forkReply.content.includes('Done.'), `${criterion}: the fork's reply ends at the part, with no "Done."`)
  assert.equal((forkReply.parts ?? []).at(-1)?.jobId, jobId, `${criterion}: nothing follows the part in the fork's reply`)
})
