// contract:mgch-tool-shown-note (MGCH-C-008.1, MGCH-C-008.2): the model is told its media are already shown to the
// user, in each generate tool's description and in each done tool result, so it does not write them into its reply as
// a markdown image or link. Observed on the requests model-script received from a real daemon.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ChatMediaRig } from './test-support/chat-media-rig'
import { GENERATE_IMAGE, GENERATE_VIDEO, partJob, sendToolTurn, structuredResult } from './test-support/tool-flow'

/** `value:mgch.tool.shown_note` of common.md's Values table: model-facing, the same in every locale. */
const SHOWN_NOTE = 'The media is already shown to the user in the chat. Do not embed it as an image or link to it; refer to it in words.'

test('MGCH-C-008.1 vector:mgch_tool_offer/to-001 the descriptions of generate_image and generate_video offered to the model each contain the shown note word for word', async (t) => {
  const criterion = 'MGCH-C-008.1'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  const chat = await rig.conversation()
  const turn = sendToolTurn(rig, chat, 'draw a fox', { call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: 'call_note_offer', after: 'Here it is.' })
  await rig.ended(await partJob(turn, criterion))
  await turn.finished()

  const first = rig.script.requests[0]
  assert.ok(first, `${criterion}: the model received no request`)
  for (const name of [GENERATE_IMAGE, GENERATE_VIDEO]) {
    const tool = first.tools.find((offered) => offered.name === name)
    assert.ok(tool, `${criterion}: ${name} was not offered [${first.tools.map((offered) => offered.name).join(', ')}]`)
    assert.ok((tool.description ?? '').includes(SHOWN_NOTE), `${criterion}: the description of ${name} lacks the shown note: ${JSON.stringify(tool.description)}`)
  }
})

test('MGCH-C-008.2 vector:mgch_tool_result/tr-001 a done job\'s tool result carries the shown note and marks its media as shown to the user', async (t) => {
  const criterion = 'MGCH-C-008.2'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  const chat = await rig.conversation()
  const callId = 'call_note_done'
  const turn = sendToolTurn(rig, chat, 'draw a fox', { call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: callId, after: 'Here it is.' })
  const end = await rig.ended(await partJob(turn, criterion))
  assert.equal(end.data.state, 'done', `${criterion}: precondition, the job ends done`)
  await turn.finished()

  const result = structuredResult(rig, callId, criterion)
  assert.equal(result.status, 'done', `${criterion}: precondition, the result is a done one`)
  assert.deepEqual({ shown_to_user: result.shown_to_user, note: result.note }, { shown_to_user: true, note: SHOWN_NOTE }, `${criterion}: the done result's shown mark and note`)
})

test('MGCH-C-008.2 vector:mgch_tool_result/tr-003 negative: a failed job\'s tool result carries its category and reason and no shown mark or note', async (t) => {
  const criterion = 'MGCH-C-008.2 negative'
  const rig = await ChatMediaRig.boot(t, { criterion, autoAllow: true })
  rig.backend.next({ failure: 'out of memory' })
  const chat = await rig.conversation()
  const callId = 'call_note_failed'
  const turn = sendToolTurn(rig, chat, 'draw a fox', { call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: callId, after: 'It failed.' })
  const end = await rig.ended(await partJob(turn, criterion))
  assert.equal(end.data.state, 'failed', `${criterion}: precondition, the job ends failed`)
  await turn.finished()

  const result = structuredResult(rig, callId, criterion)
  assert.equal(result.status, 'failed')
  assert.match(String(result.reason), /out of memory/)
  assert.equal(result.shown_to_user, undefined, `${criterion}: a failed result has no shown mark`)
  assert.equal(result.note, undefined, `${criterion}: a failed result has no shown note`)
})
