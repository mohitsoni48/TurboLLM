// flow:rtmd-side-call-log (RTMD-C-013.1 to RTMD-C-013.6): a failed title or memory side call writes one log line naming
// the kind, the conversation and the error (or the status), and never the messages' text. Every capture is judged with
// rtmd_side_call_log. On the base commit no line is written, so each test fails there with the judge's `no_line`.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { captureDaemonLog, waitUntil } from '../../media/test/test-support/jobs-capture'
import { VOICE_QUIET_MS } from '../../chat/side-work'
import { Fixtures } from './test-support/fixtures'
import { sideCallLog } from './test-support/judges'
import { HOST, RtmdDaemon } from './test-support/rtmd-daemon'
import { ScriptedCodeRunner } from './test-support/scripted-code-runner'
import { SseReader } from './test-support/sse'

const QUESTION = 'I work as a nurse in Lisbon. What should I cook tonight?'
const REPLY = 'One two three four five six.'
/** How long a failed side call has to write its line once the engine has answered it. */
const LINE_DEADLINE_MS = 3_000

async function bootWithSideCalls(t: Parameters<typeof RtmdDaemon.boot>[0]) {
  const rtmd = await RtmdDaemon.boot(t, {
    configure: (c) => {
      c.daemon.autoGenerateTitles = true
      c.daemon.experimental.memory = true
      c.daemon.autoMemoryEnabled = true
    },
  })
  const capture = captureDaemonLog()
  t.after(() => capture.restore())
  return { rtmd, fx: new Fixtures(rtmd), capture }
}

/** Takes over the voice quiet window's timers: each is held until `endQuietWindow` runs the ones still set (a
 *  cleared window is dropped, as the real timer would be). Other timers are untouched. */
function quietWindowControl(t: Parameters<typeof RtmdDaemon.boot>[0]) {
  const realSetTimeout = globalThis.setTimeout
  const realClearTimeout = globalThis.clearTimeout
  const windows = new Map<unknown, () => void>()
  t.mock.method(globalThis, 'setTimeout', ((...args: Parameters<typeof setTimeout>) => {
    const [callback, delay] = args
    if (delay !== VOICE_QUIET_MS) return Reflect.apply(realSetTimeout, globalThis, args)
    const timer = realSetTimeout(() => undefined, 2 ** 30)
    timer.unref()
    windows.set(timer, callback as () => void)
    return timer
  }) as typeof setTimeout)
  t.mock.method(globalThis, 'clearTimeout', ((timer?: Parameters<typeof clearTimeout>[0]) => {
    windows.delete(timer)
    realClearTimeout(timer)
  }) as typeof clearTimeout)
  return {
    endQuietWindow(): number {
      const due = [...windows.entries()]
      windows.clear()
      for (const [timer, callback] of due) {
        realClearTimeout(timer as Parameters<typeof clearTimeout>[0])
        callback()
      }
      return due.length
    },
  }
}

async function send(rtmd: RtmdDaemon, convId: string, body: Record<string, unknown>): Promise<void> {
  const res = await rtmd.call(HOST, `/api/v1/conversations/${convId}/messages`, { method: 'POST', body })
  assert.equal(res.status, 200)
  await new SseReader(res).rest()
}

/** The lines naming `convId`, once one appears (or none, past the deadline). */
async function linesFor(capture: { lines: string[] }, convId: string): Promise<string[]> {
  await waitUntil(() => capture.lines.some((line) => line.includes(convId)), 'a side-call line', LINE_DEADLINE_MS).catch(() => undefined)
  return [...capture.lines]
}

test('RTMD-C-013.1 RTMD-C-013.3 flow:rtmd-side-call-log: a title call whose connection is refused writes one title line with the request error and no message text; the title stays the default', async (t) => {
  const { rtmd, fx, capture } = await bootWithSideCalls(t)
  const errorMessage = await rtmd.engine.refusedRequestMessage()
  rtmd.engine.next('title', { refuse: true })
  const convId = await fx.conversation({ title: 'New chat' })
  await send(rtmd, convId, { content: QUESTION })
  await waitUntil(() => rtmd.engine.received('title').length === 1, 'the title request')
  const judged = sideCallLog({ lines: await linesFor(capture, convId), conversationId: convId, kind: 'title', errorMessage, privateTexts: [QUESTION, REPLY] })
  assert.deepEqual(judged.violations, [])
  assert.equal(rtmd.db.getConversation(convId)?.title, 'New chat')
})

test('RTMD-C-013.2 RTMD-C-013.3 flow:rtmd-side-call-log: a voice turn memory call whose connection is reset writes one memory line, the next held side call still runs, and the chat answers as one with no failure', async (t) => {
  const { rtmd, fx, capture } = await bootWithSideCalls(t)
  const quiet = quietWindowControl(t)
  rtmd.engine.next('memory', { reset: true })
  const convId = await fx.conversation({ title: 'Voice chat' })
  await send(rtmd, convId, { content: QUESTION, voice: true })
  await send(rtmd, convId, { content: 'And tomorrow? I also teach yoga.', voice: true })
  assert.equal(rtmd.engine.received('memory').length, 0, 'no held call runs inside the quiet window')
  assert.ok(quiet.endQuietWindow() >= 1, 'the voice turns opened a quiet window')
  await waitUntil(() => rtmd.engine.received('memory').length >= 2, 'the second voice turn memory request ran after the failed one')
  const judged = sideCallLog({ lines: await linesFor(capture, convId), conversationId: convId, kind: 'memory', errorMessage: 'socket hang up', privateTexts: [QUESTION, REPLY] })
  assert.deepEqual(judged.violations.filter((violation) => violation !== 'missing_error'), [])
  assert.ok(!judged.violations.includes('no_line'))
  assert.equal((await rtmd.json(HOST, `/api/v1/conversations/${convId}`)).status, 200)
  await send(rtmd, convId, { content: 'A third question' })
  assert.equal(rtmd.db.getMessages(convId).length, 6)
})

test('RTMD-C-013.4 RTMD-C-013.3 flow:rtmd-side-call-log: a title call answered 503 writes one title line naming 503, the title stays the default, and the reply streams as recorded', async (t) => {
  const { rtmd, fx, capture } = await bootWithSideCalls(t)
  rtmd.engine.next('title', { status: 503, message: 'engine is loading' })
  const convId = await fx.conversation({ title: 'New chat' })
  await send(rtmd, convId, { content: QUESTION })
  await waitUntil(() => rtmd.engine.received('title').length === 1, 'the title request')
  const judged = sideCallLog({ lines: await linesFor(capture, convId), conversationId: convId, kind: 'title', status: 503, privateTexts: [QUESTION, REPLY] })
  assert.deepEqual(judged.violations, [])
  assert.equal(rtmd.db.getConversation(convId)?.title, 'New chat')
  assert.equal(rtmd.db.getMessages(convId).at(-1)?.content, REPLY)
})

test('RTMD-C-013.5 RTMD-C-013.3 flow:rtmd-side-call-log: a memory call answered 500 writes one memory line naming 500, adds no fact, and the next send queues its side calls', async (t) => {
  const { rtmd, fx, capture } = await bootWithSideCalls(t)
  rtmd.engine.next('memory', { status: 500, message: 'engine failed' })
  const convId = await fx.conversation({ title: 'Memory chat' })
  const facts = rtmd.db.listMemoryFacts().length
  await send(rtmd, convId, { content: QUESTION })
  await waitUntil(() => rtmd.engine.received('memory').length === 1, 'the memory request')
  const judged = sideCallLog({ lines: await linesFor(capture, convId), conversationId: convId, kind: 'memory', status: 500, privateTexts: [QUESTION, REPLY] })
  assert.deepEqual(judged.violations, [])
  assert.equal(rtmd.db.listMemoryFacts().length, facts)
  await send(rtmd, convId, { content: 'I also teach yoga.' })
  await waitUntil(() => rtmd.engine.received('memory').length === 2, 'the next send queued its memory call')
})

for (const failure of ['refused', '503'] as const) {
  test(`RTMD-C-013.6 RTMD-C-013.3 flow:rtmd-side-call-log: a Code session title call ${failure === 'refused' ? 'whose connection is refused' : 'answered 503'} writes one title line, leaves both titles, and the daemon goes on with no unhandled rejection`, async (t) => {
    const { rtmd, fx, capture } = await bootWithSideCalls(t)
    const runner = new ScriptedCodeRunner()
    rtmd.scriptCodeRunner(runner.runner)
    const errorMessage = await rtmd.engine.refusedRequestMessage()
    rtmd.engine.next('title', failure === 'refused' ? { refuse: true } : { status: 503, message: 'engine is loading' })
    const { sessionId, convId } = await fx.codeSession('Add a README')
    const titlesBefore = [rtmd.db.getAgentRun(sessionId)?.title, rtmd.db.getConversation(convId)?.title]
    await fx.codeTurn(sessionId, runner, {})
    await waitUntil(() => rtmd.engine.received('title').length === 1, 'the Code session title request')
    const lines = await linesFor(capture, convId)
    const judged = sideCallLog({ lines, conversationId: convId, kind: 'title', ...(failure === 'refused' ? { errorMessage } : { status: 503 }), privateTexts: ['Add a README', 'Working on it.'] })
    assert.deepEqual(judged.violations, [])
    assert.deepEqual([rtmd.db.getAgentRun(sessionId)?.title, rtmd.db.getConversation(convId)?.title], titlesBefore)
    assert.equal((await rtmd.json(HOST, '/api/v1/code/sessions')).status, 200)
    await send(rtmd, await fx.conversation(), { content: 'Still here?' })
    assert.ok(!lines.some((line) => /unhandled/i.test(line)), lines.filter((line) => /unhandled/i.test(line)).join('\n'))
  })
}
