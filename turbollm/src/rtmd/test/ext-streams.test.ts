// External Chat API runs: flow:rtmd-ext-streams (RTMD-C-010.1, RTMD-C-010.4), contract:rtmd-ext-after-cursor
// (RTMD-C-010.2, RTMD-C-010.3), contract:rtmd-ext-generate-202 (RTMD-C-004.2), flow:rtmd-ext-idempotent-replay
// (RTMD-C-004.3) and contract:rtmd-ext-audit-then-scope (RTMD-C-001.5). Behaviour the refactor keeps: these pass on the
// base commit.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { judgeReplay, readCorpus } from './test-support/corpus'
import { Fixtures, pausedSteps } from './test-support/fixtures'
import { afterCursor } from './test-support/judges'
import { type Caller, RtmdDaemon } from './test-support/rtmd-daemon'
import { rtmdCases } from './test-support/rtmd-spec'
import { SseReader } from './test-support/sse'

const E1: Caller = { from: 'host', key: 'E1' }
const E3: Caller = { from: 'host', key: 'E3' }
const BASE = '/api/ext/v1'
const SIX = [{ text: 'One' }, { text: ' two' }, { text: ' three' }, { text: ' four' }, { text: ' five' }, { text: ' six.' }]
/** The run replay buffer's size (ext/run-manager.ts DEFAULT_BUFFER_CAP): no seam sets it, so an aged-out run is made
 *  by sending more frames than it holds. */
const RUN_BUFFER_FRAMES = 5000

interface RunRecord {
  id: string
  status: string
  message_id: string
  event_seq: number
}

async function generate(rtmd: RtmdDaemon, chatId: string, init: { body?: Record<string, unknown>; headers?: Record<string, string>; caller?: Caller } = {}): Promise<Response> {
  return rtmd.call(init.caller ?? E1, `${BASE}/chats/${chatId}/messages/generate`, { method: 'POST', body: { content: 'Count to six', ...init.body }, headers: init.headers })
}

async function finished(rtmd: RtmdDaemon, runId: string): Promise<RunRecord> {
  const stream = await rtmd.call(E1, `${BASE}/runs/${runId}/stream`)
  if (stream.status === 200) await new SseReader(stream).rest()
  else await stream.text()
  return (await rtmd.json<RunRecord>(E1, `${BASE}/runs/${runId}`)).body
}

test('RTMD-C-010.1 flow:rtmd-ext-streams: generate with an event-stream Accept starts with an un-numbered run frame at event_seq 0, then frames numbered from 1 with id equal to their event_seq', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  const res = await generate(rtmd, await fx.extChat(), { headers: { Accept: 'text/event-stream' } })
  const frames = await new SseReader(res).rest()
  const [head, ...rest] = frames as { event: string; id: string | null; data: Record<string, unknown> }[]
  const dataOf = (frame: { data: unknown }) => (typeof frame.data === 'object' && frame.data !== null ? (frame.data as Record<string, unknown>) : {})
  assert.equal(head.event, 'run')
  assert.equal(head.id, null)
  assert.deepEqual(Object.keys(head.data).sort(), ['event_seq', 'message_id', 'run_id', 'user_message_id'])
  assert.equal(head.data.event_seq, 0)
  assert.ok(rest.length > 0)
  rest.forEach((frame, index) => {
    assert.equal(frame.id, String(index + 1), `frame ${index + 1}: ${JSON.stringify(frame)}`)
    if ('event_seq' in dataOf(frame)) assert.equal(dataOf(frame).event_seq, index + 1)
  })
})

test('RTMD-C-010.2 RTMD-C-010.3 contract:rtmd-ext-after-cursor: every after cursor of the vector judge gets the status, code, param and first frame the judge gives', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  const small = await finished(rtmd, ((await (await generate(rtmd, await fx.extChat())).json()) as RunRecord).id)
  rtmd.engine.next('turn', { steps: Array.from({ length: RUN_BUFFER_FRAMES + 300 }, (_, i) => ({ text: `${i} ` })) })
  const big = await finished(rtmd, ((await (await generate(rtmd, await fx.extChat())).json()) as RunRecord).id)
  const bigOldest = big.event_seq - RUN_BUFFER_FRAMES + 1
  assert.ok(bigOldest > 1, `the long run kept every frame: event_seq ${big.event_seq}`)
  const wrong: string[] = []
  for (const vector of rtmdCases('rtmd_after_cursor')) {
    const input = vector.input as { after: string | null; lastSeq: number; oldestRetained: number }
    const aged = input.oldestRetained > 1
    const run = aged ? big : small
    // The case's cursor on a run of this daemon's shape: a cursor named relative to the oldest kept frame keeps that
    // relation; a run with no frame yet is not made (ac-010: a finished run's own last frame stands for it).
    const after = aged && input.after !== null && Number(input.after) === input.oldestRetained - 1 ? String(bigOldest - 1) : input.after === '0' && input.lastSeq === 0 ? String(run.event_seq) : input.after === '6' ? String(run.event_seq + 1) : input.after === '5' && input.lastSeq === 5 ? String(run.event_seq) : input.after
    const expected = afterCursor({ after, lastSeq: run.event_seq, oldestRetained: aged ? bigOldest : 1 })
    const res = await rtmd.call(E1, `${BASE}/runs/${run.id}/stream${after === null ? '' : `?after=${after}`}`)
    if (res.status !== expected.status) {
      wrong.push(`${vector.id} after=${after}: ${res.status} ${await res.text()} (judge: ${JSON.stringify(expected)})`)
      continue
    }
    if (res.status !== 200) {
      const error = ((await res.json()) as { error: { code: string; param?: string } }).error
      const want = expected as { code?: string; param?: string }
      if (error.code !== want.code || want.param !== error.param) wrong.push(`${vector.id}: ${JSON.stringify(error)} (judge: ${JSON.stringify(expected)})`)
      continue
    }
    const [first] = await new SseReader(res).take(1).catch(() => [])
    const firstId = first && 'id' in first ? Number(first.id) : null
    const wantFirst = (expected as { firstFrameId: number | null }).firstFrameId
    if (firstId !== wantFirst) wrong.push(`${vector.id}: first frame ${firstId} (judge: ${wantFirst})`)
  }
  assert.deepEqual(wrong, [])
})

test('RTMD-C-010.4 flow:rtmd-ext-streams: closing generate stream or a run stream mid-run leaves each run running to completion', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  rtmd.engine.next('turn', { steps: pausedSteps('ext-close-a', SIX.slice(0, 2), SIX.slice(2)) })
  const genReader = new SseReader(await generate(rtmd, await fx.extChat(), { headers: { Accept: 'text/event-stream' } }))
  const [head] = await genReader.take(3)
  await rtmd.engine.reached('ext-close-a')
  genReader.close()
  rtmd.engine.next('turn', { steps: pausedSteps('ext-close-b', SIX.slice(0, 2), SIX.slice(2)) })
  const second = (await (await generate(rtmd, await fx.extChat())).json()) as RunRecord
  await rtmd.engine.reached('ext-close-b')
  const runReader = new SseReader(await rtmd.call(E1, `${BASE}/runs/${second.id}/stream`))
  await runReader.take(1)
  runReader.close()
  rtmd.engine.release('ext-close-a')
  rtmd.engine.release('ext-close-b')
  for (const runId of [(head as { data: { run_id: string } }).data.run_id, second.id]) {
    const run = await finished(rtmd, runId)
    assert.equal(run.status, 'complete', JSON.stringify(run))
    const reply: { body: { content: string } } = await rtmd.json<{ content: string }>(E1, `${BASE}/messages/${run.message_id}`)
    assert.equal(reply.body.content, 'One two three four five six.')
  }
})

test('RTMD-C-004.2 contract:rtmd-ext-generate-202: generate without an event-stream Accept answers 202 with the recorded run record, and X-Ext-User-Message-Id names the user message it created', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  const res = await generate(rtmd, await fx.extChat())
  const body = (await res.json()) as RunRecord
  const recorded = readCorpus('ext').cases.find((c) => c.id === 'ex-generate-202')
  assert.ok(recorded)
  const verdict = judgeReplay(recorded, { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? '', 'x-ext-user-message-id': res.headers.get('x-ext-user-message-id') ?? '' }, body }, {})
  assert.equal(verdict.reason, 'equal', verdict.differences.join('; '))
  const userMessageId = res.headers.get('x-ext-user-message-id') ?? ''
  const message = await rtmd.json<{ role: string; content: string }>(E1, `${BASE}/messages/${userMessageId}`)
  assert.deepEqual([message.status, message.body.role, message.body.content], [200, 'user', 'Count to six'])
  assert.notEqual(userMessageId, body.message_id)
  await finished(rtmd, body.id)
})

test('RTMD-C-004.3 flow:rtmd-ext-idempotent-replay: a retry with the same key and owner reattaches to the same run, another owner does not, and two calls started together make one run', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  const chatId = await fx.extChat('E1', { owner: 'alice' })
  rtmd.engine.next('turn', { steps: pausedSteps('idempotent', SIX.slice(0, 2), SIX.slice(2)) })
  const headers = { 'Idempotency-Key': 'rtmd-key-x' }
  const first = (await (await generate(rtmd, chatId, { headers, body: { owner: 'alice' } })).json()) as RunRecord
  await rtmd.engine.reached('idempotent')
  const again = await generate(rtmd, chatId, { headers, body: { owner: 'alice' } })
  const replayed = (await again.json()) as RunRecord
  assert.equal(replayed.id, first.id, `the retry answered ${again.status} ${JSON.stringify(replayed)}`)
  const messages = await rtmd.json<{ data: { role: string }[] }>(E1, `${BASE}/chats/${chatId}/messages?owner=alice`)
  assert.equal(messages.body.data.filter((m) => m.role === 'user').length, 1)
  const runs = await rtmd.json<{ data: RunRecord[] }>(E1, `${BASE}/runs?owner=alice`)
  assert.equal(runs.body.data.length, 1)
  const other = await generate(rtmd, chatId, { headers, body: { owner: 'bob' } })
  assert.notEqual(other.status, 202, 'another owner does not reattach to alice\'s run')
  await other.text()
  rtmd.engine.release('idempotent')
  await finished(rtmd, first.id)
  const together = await fx.extChat()
  rtmd.engine.next('turn', { steps: pausedSteps('together', SIX.slice(0, 2), SIX.slice(2)) })
  const both = await Promise.all([generate(rtmd, together, { headers: { 'Idempotency-Key': 'rtmd-key-y' } }), generate(rtmd, together, { headers: { 'Idempotency-Key': 'rtmd-key-y' } })])
  const answers = await Promise.all(both.map(async (res) => ({ status: res.status, body: (await res.json()) as RunRecord })))
  // One run: the base commit answers the second call 409 generation_in_flight (the chat's reservation) rather than
  // the same run_id, so that is the recorded answer the candidate must keep (test author's spec feedback).
  const started = answers.filter((answer) => answer.status === 202)
  assert.equal(started.length, 1, `two calls together answered ${JSON.stringify(answers)}`)
  const second = answers.find((answer) => answer !== started[0])
  assert.ok(second?.body.id === started[0].body.id || (second?.status === 409 && (second.body as unknown as { error: { code: string } }).error.code === 'generation_in_flight'), JSON.stringify(second))
  const runsOfChat = await rtmd.json<{ data: { chat_id: string }[] }>(E1, `${BASE}/runs`)
  assert.equal(runsOfChat.body.data.filter((run) => run.chat_id === together).length, 1)
  rtmd.engine.release('together')
  await finished(rtmd, started[0].body.id)
})

test('RTMD-C-001.5 contract:rtmd-ext-audit-then-scope: a key without runs:write gets the recorded scope refusal, one run.start audit row records it, and nothing is stored; with the scope it starts a run', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  const chatId = await fx.extChat()
  const audit = async () => (await rtmd.json<{ data: { action: string; status: number }[] }>(E1, `${BASE}/audit`)).body.data.filter((row) => row.action === 'run.start')
  const before = await audit()
  const refused = await generate(rtmd, chatId, { caller: E3, headers: { 'Idempotency-Key': 'rtmd-scope' } })
  const recorded = readCorpus('ext').cases.find((c) => c.id === 'ex-generate-scope-refused')
  assert.ok(recorded)
  const verdict = judgeReplay(recorded, { status: refused.status, headers: { 'content-type': refused.headers.get('content-type') ?? '' }, body: await refused.json() }, {})
  assert.equal(verdict.reason, 'equal', verdict.differences.join('; '))
  const after = await audit()
  assert.equal(after.length, before.length + 1)
  assert.equal(after.filter((row) => !before.includes(row)).length >= 1, true)
  assert.ok(after.some((row) => row.status === 403), JSON.stringify(after))
  const messages = await rtmd.json<{ data: unknown[] }>(E1, `${BASE}/chats/${chatId}/messages`)
  assert.deepEqual(messages.body.data, [])
  const allowed = await generate(rtmd, chatId, { headers: { 'Idempotency-Key': 'rtmd-scope' } })
  assert.equal(allowed.status, 202, 'no idempotency entry was left by the refused call')
  await finished(rtmd, ((await allowed.json()) as RunRecord).id)
  assert.ok((await audit()).some((row) => row.status === 202), 'the audit row records the success')
})
