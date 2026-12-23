// flow:rtmd-chat-viewer (RTMD-C-008.1 to RTMD-C-008.4), flow:rtmd-chat-viewer-revoked (RTMD-C-008.5),
// flow:rtmd-code-stream (RTMD-C-009.1) and flow:rtmd-code-stream-revoked (RTMD-C-009.2). The keepalive is driven by the
// mocked interval clock; a stream "ends with no further frame" when it closes rather than sending one.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { waitUntil } from '../../media/test/test-support/jobs-capture'
import { Fixtures, pausedSteps } from './test-support/fixtures'
import type { Frame } from './test-support/judges'
import { HOST, LAN_K, RtmdDaemon } from './test-support/rtmd-daemon'
import { rtmdValue } from './test-support/rtmd-spec'
import { ScriptedCodeRunner } from './test-support/scripted-code-runner'
import { SseReader } from './test-support/sse'

const events = (frames: Frame[]) => frames.map((frame) => ('event' in frame ? frame.event : `: ${frame.comment}`))
const SIX = [{ text: 'One' }, { text: ' two' }, { text: ' three' }, { text: ' four' }, { text: ' five' }, { text: ' six.' }]

test('RTMD-C-008.1 flow:rtmd-chat-viewer: after the turn ends, a viewer from fromSeq 3 starts at frame id 3 and the rest follow in order', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  const turn = await fx.chatWithTurn()
  const frames = await new SseReader(await rtmd.call(HOST, `/api/v1/conversations/${turn.convId}/stream?run=${turn.replyId}&fromSeq=3`)).rest()
  const ids = frames.flatMap((frame) => ('id' in frame && frame.id !== null ? [Number(frame.id)] : []))
  assert.equal(ids[0], 3)
  assert.deepEqual(ids, ids.map((_, i) => 3 + i))
})

test('RTMD-C-008.2 flow:rtmd-chat-viewer: a viewer of an idle chat without run answers 200 with an event stream that ends with no frame', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  const res = await rtmd.call(HOST, `/api/v1/conversations/${await fx.conversation()}/stream`)
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type') ?? '', /^text\/event-stream/)
  assert.deepEqual(await new SseReader(res).rest(), [])
})

test('RTMD-C-008.3 flow:rtmd-chat-viewer: a viewer opened mid-reply gets meta with no id first, then the numbered frames', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  const id = await fx.conversation()
  const paused = await fx.pausedTurn(id, 'mid-reply')
  const viewer = new SseReader(await rtmd.call(HOST, `/api/v1/conversations/${id}/stream`))
  const [first] = await viewer.take(1)
  assert.ok('event' in first && first.event === 'meta' && first.id === null, JSON.stringify(first))
  await paused.release()
  const rest = await viewer.rest()
  assert.ok(rest.every((frame) => 'event' in frame && frame.id !== null), JSON.stringify(rest))
})

test('RTMD-C-008.4 flow:rtmd-chat-viewer: with no frame due, a keepalive comment arrives once the keepalive time has passed and not before, and the stream stays open', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  const keepaliveMs = rtmdValue('rtmd.chat_stream_keepalive_ms')
  const id = await fx.conversation()
  const paused = await fx.pausedTurn(id, 'keepalive')
  // The viewer's interval is taken over: its period is read, and its tick is run by the test (the mocked interval of
  // node:test has no unref, which the viewer calls).
  const realSetInterval = globalThis.setInterval
  const ticks: { delay: number; tick: () => void }[] = []
  t.mock.method(globalThis, 'setInterval', ((callback: () => void, delay: number) => {
    const timer = realSetInterval(() => undefined, 2 ** 30)
    timer.unref()
    ticks.push({ delay, tick: callback })
    return timer
  }) as typeof setInterval)
  const viewer = new SseReader(await rtmd.call(HOST, `/api/v1/conversations/${id}/stream`))
  const replayed = await viewer.endsWithin(300)
  assert.equal(replayed.ended, false)
  t.mock.restoreAll()
  const keepalives = ticks.filter((entry) => entry.delay === keepaliveMs)
  assert.equal(keepalives.length, 1, `the viewer's intervals: ${ticks.map((entry) => entry.delay)}`)
  assert.equal((await viewer.endsWithin(200)).framesAfter.length, 0, 'nothing before the keepalive time')
  keepalives[0].tick()
  const [keepalive] = await viewer.take(1)
  assert.deepEqual(keepalive, { comment: 'keepalive' })
  const after = await viewer.endsWithin(200)
  assert.equal(after.ended, false, 'the stream stays open')
  await paused.release()
  viewer.close()
})

test("RTMD-C-008.5 flow:rtmd-chat-viewer-revoked: revoking K ends K's viewer with no further frame and stops K's turn; the other key's viewer ends with the stopped turn", async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  const id = await fx.conversation()
  rtmd.engine.next('turn', { steps: pausedSteps('revoke-viewer', SIX.slice(0, 2), SIX.slice(2)) })
  const started = await rtmd.call(LAN_K, `/api/v1/conversations/${id}/messages`, { method: 'POST', body: { content: 'Count to six' } })
  const starter = new SseReader(started)
  const [meta] = await starter.take(1)
  await rtmd.engine.reached('revoke-viewer')
  const replyId = (meta as { data: { assistantMessageId: string } }).data.assistantMessageId
  const kViewer = new SseReader(await rtmd.call(LAN_K, `/api/v1/conversations/${id}/stream?run=${replyId}`))
  const otherViewer = new SseReader(await rtmd.call({ from: 'lan', key: 'K2' }, `/api/v1/conversations/${id}/stream?run=${replyId}`))
  // Every frame sent before the revocation is read first: what is judged is what comes after it.
  assert.equal((await kViewer.endsWithin(300)).ended, false)
  assert.equal((await otherViewer.endsWithin(300)).ended, false)
  await rtmd.revoke('K')
  const kEnd = await kViewer.endsWithin(5_000)
  assert.equal(kEnd.ended, true, "K's viewer was not ended")
  assert.deepEqual(kEnd.framesAfter, [], "K's viewer got frames after the revocation")
  rtmd.engine.release('revoke-viewer')
  const otherFrames = await otherViewer.rest()
  await starter.rest().catch(() => [])
  await waitUntil(() => rtmd.db.getMessage(replyId)?.stats.aborted === true, 'the turn K started is saved as stopped')
  assert.ok(!events(otherFrames).includes('error'), events(otherFrames).join(','))
  assert.notEqual(rtmd.db.getMessage(replyId)?.content, 'One two three four five six.', 'the turn ran on past the revocation')
})

test('RTMD-C-009.1 flow:rtmd-code-stream: a Code stream opened mid-turn starts with meta, queue and todos, then numbered frames; with no checklist there is no todos frame', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  const runner = new ScriptedCodeRunner()
  rtmd.scriptCodeRunner(runner.runner)
  for (const todos of [true, false]) {
    const { sessionId } = await fx.codeSession()
    const release = await fx.pausedCodeTurn(sessionId, runner, `code-stream-${todos}`, todos)
    await rtmd.json(HOST, `/api/v1/code/sessions/${sessionId}/messages`, { method: 'POST', body: { content: 'Queued after' } })
    const stream = new SseReader(await rtmd.call(HOST, `/api/v1/code/sessions/${sessionId}/stream`))
    const head = await stream.take(todos ? 4 : 3)
    const names = events(head)
    assert.deepEqual(names.slice(0, todos ? 3 : 2), todos ? ['meta', 'queue', 'todos'] : ['meta', 'queue'])
    const numberedFrame = head.at(-1) as { id: string | null }
    assert.notEqual(numberedFrame.id, null, `after the head come numbered frames: ${names}`)
    stream.close()
    await release()
  }
})

test("RTMD-C-009.2 flow:rtmd-code-stream-revoked: revoking K ends K's Code stream with no frame after, and the session's run still completes", async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  const runner = new ScriptedCodeRunner()
  rtmd.scriptCodeRunner(runner.runner)
  const { sessionId, convId } = await fx.codeSession()
  runner.next({ pause: 'code-revoke' })
  await rtmd.json(HOST, `/api/v1/code/sessions/${sessionId}/messages`, { method: 'POST', body: {} })
  await runner.reached('code-revoke')
  const stream = new SseReader(await rtmd.call(LAN_K, `/api/v1/code/sessions/${sessionId}/stream`))
  assert.equal((await stream.endsWithin(300)).ended, false)
  await rtmd.revoke('K')
  const end = await stream.endsWithin(5_000)
  assert.equal(end.ended, true, "K's Code stream was not ended")
  assert.deepEqual(end.framesAfter, [])
  runner.release('code-revoke')
  await new SseReader(await rtmd.call(HOST, `/api/v1/code/sessions/${sessionId}/stream`)).rest()
  assert.equal(rtmd.db.getMessages(convId).at(-1)?.content, 'Working on it.')
})
