// contract:rtmd-malformed-body (RTMD-C-011.1 to RTMD-C-011.4, RTMD-C-011.6, RTMD-C-011.9 to RTMD-C-011.13). Each
// malformed request is sent with the bodies `{"content":` and whitespace only; the answers are judged with
// rtmd_malformed_answer and the placements with rtmd_malformed_placement. On the base commit the malformed bodies are
// read as empty, so the RTMD-C-011.1 to .4, .9, .10 and .13 (existing session) tests fail there by design.
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { test } from 'node:test'
import { judgeReplay, readCorpus } from './test-support/corpus'
import { Fixtures, SEND_BODY_CAP } from './test-support/fixtures'
import { malformedAnswer, malformedPlacement } from './test-support/judges'
import { HOST, OPEN_LAN, RtmdDaemon } from './test-support/rtmd-daemon'
import { SseReader } from './test-support/sse'

const BODIES = ['{"content":', '   ']
const E1 = { from: 'host', key: 'E1' } as const

async function answerOf(res: Response): Promise<{ status: number; body: unknown }> {
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

function assertMalformed(group: 'chat' | 'code' | 'ext', answer: { status: number; body: unknown }, what: string): void {
  const judged = malformedAnswer({ group, answer })
  assert.deepEqual(judged.violations, [], `${what} answered ${answer.status} ${JSON.stringify(answer.body)}`)
}

test('RTMD-C-011.1 contract:rtmd-malformed-body: a malformed body to the send route gets 400 invalid_input with the malformed-JSON message, and nothing is stored', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  assert.equal(malformedPlacement({ route: 'send', failing: ['malformed'] }).answeredBy, 'malformed')
  for (const body of BODIES) {
    const id = await fx.conversation()
    const answer = await answerOf(await rtmd.call(HOST, `/api/v1/conversations/${id}/messages`, { method: 'POST', body }))
    assertMalformed('chat', answer, `send with ${JSON.stringify(body)}`)
    assert.deepEqual(rtmd.db.getMessages(id), [])
    assert.deepEqual(fx.attachmentFiles(), [])
  }
})

test('RTMD-C-011.2 contract:rtmd-malformed-body: a malformed body to continue gets the malformed answer, with no placeholder, nothing set aside and no engine request', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  for (const body of BODIES) {
    const turn = await fx.chatWithTurn()
    const before = fx.storeView(turn.convId)
    const turns = rtmd.engine.received('turn').length
    const res = await rtmd.call(HOST, `/api/v1/conversations/${turn.convId}/continue`, { method: 'POST', body })
    if ((res.headers.get('content-type') ?? '').startsWith('text/event-stream')) await new SseReader(res).rest()
    const answer = res.bodyUsed ? { status: res.status, body: 'a plain continue streamed' } : await answerOf(res)
    assertMalformed('chat', answer, `continue with ${JSON.stringify(body)}`)
    assert.deepEqual(fx.storeView(turn.convId), before)
    assert.equal(rtmd.engine.received('turn').length, turns)
  }
})

test('RTMD-C-011.3 contract:rtmd-malformed-body: a malformed body to POST /api/v1/code/sessions gets the malformed answer and the session list is unchanged', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  for (const body of BODIES) {
    const before = (await rtmd.json(HOST, '/api/v1/code/sessions')).body
    const answer = await answerOf(await rtmd.call(HOST, '/api/v1/code/sessions', { method: 'POST', body }))
    assertMalformed('code', answer, `Code create with ${JSON.stringify(body)}`)
    assert.deepEqual((await rtmd.json(HOST, '/api/v1/code/sessions')).body, before)
  }
})

test('RTMD-C-011.4 contract:rtmd-malformed-body: a malformed generate gets the External Chat API malformed answer, stores no message, run or idempotency entry', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  for (const [index, body] of BODIES.entries()) {
    const chatId = await fx.extChat()
    const key = `rtmd-malformed-${index}`
    const path = `/api/ext/v1/chats/${chatId}/messages/generate`
    const answer = await answerOf(await rtmd.call(E1, path, { method: 'POST', body, headers: { 'Idempotency-Key': key } }))
    assertMalformed('ext', answer, `generate with ${JSON.stringify(body)}`)
    const messages = await rtmd.json<{ data: unknown[] }>(E1, `/api/ext/v1/chats/${chatId}/messages`)
    assert.deepEqual(messages.body.data, [], 'no message stored')
    const runs = await rtmd.json<{ data: { chat_id: string }[] }>(E1, '/api/ext/v1/runs')
    assert.deepEqual(runs.body.data.filter((run) => run.chat_id === chatId), [], 'no run started')
    const fresh = await rtmd.json<{ id: string }>(E1, path, { method: 'POST', body: { content: 'Now well formed' }, headers: { 'Idempotency-Key': key } })
    assert.equal(fresh.status, 202, 'the same Idempotency-Key starts a fresh run: no entry was stored for the malformed call')
    await fx.settleExtRuns()
  }
})

test('RTMD-C-011.6 contract:rtmd-malformed-body: continue with no body and with a zero-length body starts a plain continue, equal to the recorded one', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  const recorded = readCorpus('chat').cases.find((c) => c.id === 'ch-continue-plain')
  assert.ok(recorded)
  for (const init of [{ method: 'POST' }, { method: 'POST', body: '', headers: { 'content-type': 'application/json' } }]) {
    const turn = await fx.chatWithTurn()
    const res = await rtmd.call(HOST, `/api/v1/conversations/${turn.convId}/continue`, init)
    const frames = await new SseReader(res).rest()
    const verdict = judgeReplay(recorded, { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? '' }, frames }, { '<origin>': rtmd.origin })
    assert.equal(verdict.reason, 'equal', verdict.differences.join('; '))
  }
})

test('RTMD-C-011.9 contract:rtmd-malformed-body: a malformed send to an unknown conversation gets the malformed answer, not 404, and creates no conversation', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  assert.equal(malformedPlacement({ route: 'send', failing: ['malformed', 'unknown_conversation'] }).answeredBy, 'malformed')
  for (const body of BODIES) {
    const answer = await answerOf(await rtmd.call(HOST, '/api/v1/conversations/rtmd-unknown/messages', { method: 'POST', body }))
    assertMalformed('chat', answer, `send to an unknown chat with ${JSON.stringify(body)}`)
    assert.equal(rtmd.db.getConversation('rtmd-unknown'), null)
  }
})

test('RTMD-C-011.10 contract:rtmd-malformed-body: a malformed continue of an unknown conversation gets the malformed answer, not 404', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  assert.equal(malformedPlacement({ route: 'continue', failing: ['malformed', 'unknown_conversation'] }).answeredBy, 'malformed')
  for (const body of BODIES) {
    const answer = await answerOf(await rtmd.call(HOST, '/api/v1/conversations/rtmd-unknown/continue', { method: 'POST', body }))
    assertMalformed('chat', answer, `continue of an unknown chat with ${JSON.stringify(body)}`)
  }
})

test('RTMD-C-011.11 contract:rtmd-malformed-body: a malformed send declaring a length one byte over the cap gets 413 payload_too_large before any body byte is sent', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  assert.equal(malformedPlacement({ route: 'send', failing: ['malformed', 'body_cap'] }).answeredBy, 'body_cap')
  const id = await fx.conversation()
  const answer = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(`${rtmd.origin}/api/v1/conversations/${id}/messages`, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': String(SEND_BODY_CAP + 1) }, signal: AbortSignal.timeout(20_000) }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => {
        body += chunk
      })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
    })
    req.on('error', reject)
    req.flushHeaders()
  })
  assert.equal(answer.status, 413)
  const recorded = readCorpus('chat').cases.find((c) => c.id === 'ch-send-malformed-over-cap')
  assert.deepEqual(JSON.parse(answer.body), recorded?.answer.body)
  assert.deepEqual(rtmd.db.getMessages(id), [])
})

test('RTMD-C-011.12 contract:rtmd-malformed-body: a malformed send from a keyless peer to a Code session conversation gets the gate 403 api_key_required, as recorded, and nothing is stored', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  assert.equal(malformedPlacement({ route: 'send', failing: ['malformed', 'conversation_gate'] }).answeredBy, 'conversation_gate')
  const recorded = readCorpus('chat').cases.find((c) => c.id === 'ch-send-malformed-code-gate')
  for (const body of BODIES) {
    const id = fx.codeConversation()
    const answer = await answerOf(await rtmd.call(OPEN_LAN, `/api/v1/conversations/${id}/messages`, { method: 'POST', body }))
    assert.deepEqual(answer, { status: recorded?.answer.status, body: recorded?.answer.body })
    assert.equal(rtmd.db.getMessages(id).length, 1)
  }
})

test('RTMD-C-011.13 contract:rtmd-malformed-body: a malformed Code title of an unknown session keeps its 404, and of an existing session gets the malformed answer and keeps its title', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  assert.equal(malformedPlacement({ route: 'code_session_first', failing: ['malformed', 'unknown_session'] }).answeredBy, 'unknown_session')
  for (const body of BODIES) {
    const unknown = await answerOf(await rtmd.call(HOST, '/api/v1/code/sessions/rtmd-unknown/title', { method: 'PATCH', body }))
    assert.equal(unknown.status, 404)
    assert.equal((unknown.body as { error: { code: string } }).error.code, 'not_found')
  }
  for (const body of BODIES) {
    const { sessionId } = await fx.codeSession('Keep this title')
    const answer = await answerOf(await rtmd.call(HOST, `/api/v1/code/sessions/${sessionId}/title`, { method: 'PATCH', body }))
    assertMalformed('code', answer, `title with ${JSON.stringify(body)}`)
    assert.equal(rtmd.db.getAgentRun(sessionId)?.title, 'Keep this title')
  }
})
