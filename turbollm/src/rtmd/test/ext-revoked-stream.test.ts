// flow:rtmd-ext-revoked-stream (RTMD-C-012.1 to RTMD-C-012.4), run with E1 used from a LAN peer and from the host. On
// the base commit the streams opened with E1 keep receiving frames after E1 is revoked, so RTMD-C-012.1 and
// RTMD-C-012.2 fail there by design.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Fixtures, pausedSteps } from './test-support/fixtures'
import { type Caller, RtmdDaemon } from './test-support/rtmd-daemon'
import { SseReader } from './test-support/sse'

const BASE = '/api/ext/v1'
const SIX = [{ text: 'One' }, { text: ' two' }, { text: ' three' }, { text: ' four' }, { text: ' five' }, { text: ' six.' }]
const E2: Caller = { from: 'host', key: 'E2' }

for (const from of ['lan', 'host'] as const) {
  test(`RTMD-C-012.1 RTMD-C-012.2 RTMD-C-012.3 RTMD-C-012.4 flow:rtmd-ext-revoked-stream (E1 from the ${from}): revoking E1 closes its generate and run streams with no frame after; the run completes and E2's stream gets every frame`, async (t) => {
    const rtmd = await RtmdDaemon.boot(t)
    const fx = new Fixtures(rtmd)
    const e1: Caller = { from, key: 'E1' }
    const chatId = await fx.extChat()
    rtmd.engine.next('turn', { steps: pausedSteps('before-frame-3', SIX.slice(0, 2), SIX.slice(2)) })
    const generate = new SseReader(await rtmd.call(e1, `${BASE}/chats/${chatId}/messages/generate`, { method: 'POST', body: { content: 'Count to six' }, headers: { Accept: 'text/event-stream' } }))
    const [head] = await generate.take(1)
    await rtmd.engine.reached('before-frame-3')
    const runId = (head as { data: { run_id: string } }).data.run_id
    const runStream = new SseReader(await rtmd.call(e1, `${BASE}/runs/${runId}/stream`))
    const e2Stream = new SseReader(await rtmd.call(E2, `${BASE}/runs/${runId}/stream`))
    for (const reader of [generate, runStream, e2Stream]) assert.equal((await reader.endsWithin(300)).ended, false, 'each stream is open at the pause')
    const e2Before = e2Stream.frames.length
    await rtmd.revoke('E1')
    const generateEnd = await generate.endsWithin(2_000)
    const runEnd = await runStream.endsWithin(2_000)
    await t.test('RTMD-C-012.1 the generate stream opened with E1 closes after the revocation, before the release, with no frame after it', () => {
      assert.deepEqual(generateEnd, { ended: true, framesAfter: [] })
    })
    await t.test('RTMD-C-012.2 the run stream opened with E1 closes the same way', () => {
      assert.deepEqual(runEnd, { ended: true, framesAfter: [] })
    })
    rtmd.engine.release('before-frame-3')
    const e2Rest = await e2Stream.rest()
    await t.test('RTMD-C-012.3 the run reads complete with E2 and its reply holds every scripted frame', async () => {
      const run = await rtmd.json<{ status: string; message_id: string }>(E2, `${BASE}/runs/${runId}`)
      assert.equal(run.body.status, 'complete')
      const reply = await rtmd.json<{ content: string }>(E2, `${BASE}/messages/${run.body.message_id}`)
      assert.equal(reply.body.content, 'One two three four five six.')
    })
    await t.test("RTMD-C-012.4 E2's stream receives every frame from the pause to the run's last, in order, then ends", () => {
      const all = e2Stream.frames.slice(e2Before)
      assert.deepEqual(all.length, e2Rest.length)
      const deltas = e2Stream.frames.flatMap((frame) => ('event' in frame && frame.event === 'delta' ? [(frame.data as { delta?: string; text?: string }).delta ?? (frame.data as { text?: string }).text ?? ''] : []))
      assert.ok(deltas.join('').includes(' three four five six.'), JSON.stringify(e2Stream.frames))
      const ids = e2Stream.frames.flatMap((frame) => ('id' in frame && frame.id !== null ? [Number(frame.id)] : []))
      assert.deepEqual(ids, ids.map((_, i) => ids[0] + i))
    })
  })
}
