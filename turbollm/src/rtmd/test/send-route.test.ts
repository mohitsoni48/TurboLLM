// The send route: contract:rtmd-send-refusal-order (RTMD-C-005.1), contract:rtmd-send-body-cap (RTMD-C-005.3),
// flow:rtmd-send-stream (RTMD-C-005.4), flow:rtmd-concurrent-sends (RTMD-C-005.5), flow:rtmd-send-survives-close
// (RTMD-C-005.6), contract:rtmd-capability-refusals (RTMD-C-005.8) and flow:rtmd-refused-send-stores-nothing
// (RTMD-C-005.10, RTMD-C-005.11). Each runs on the base commit's code as on the candidate's: they characterise
// behaviour the refactor must keep.
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { test } from 'node:test'
import { judgeReplay, readCorpus } from './test-support/corpus'
import { Fixtures, PNG_1X1, pausedSteps, SEND_BODY_CAP, VOICE_CLIP } from './test-support/fixtures'
import { sendRefusalOrder } from './test-support/judges'
import { HOST, type RtmdDaemon, RtmdDaemon as Daemon } from './test-support/rtmd-daemon'
import { rtmdCases, rtmdValue } from './test-support/rtmd-spec'
import { numbered, SseReader } from './test-support/sse'

const BAD_CLIP = 'data:text/plain;base64,AAAA'
const CSV_REF = `attachment:${'a'.repeat(64)}.csv`

type Check = 'body_cap' | 'non_string_fields' | 'forced_generation' | 'field_types' | 'reply_mode' | 'voice_clips' | 'clip_in_images' | 'non_image_attachment' | 'empty_message' | 'unknown_conversation' | 'upstream_refusal' | 'model_capability' | 'busy_chat'

/** What makes a send fail one check: body fields, and the daemon state it needs. */
interface Failure {
  body?: Record<string, unknown>
  overCap?: true
  unknownConversation?: true
  modelDown?: true
  cannotHear?: true
  busy?: true
}

const FAILURES: Record<Exclude<Check, 'forced_generation'>, Failure> = {
  body_cap: { overCap: true },
  non_string_fields: { body: { content: 5 } },
  field_types: { body: { images: 'not-a-list' } },
  reply_mode: { body: { replyAudio: 'yes' } },
  voice_clips: { body: { audio: [BAD_CLIP] } },
  clip_in_images: { body: { images: [VOICE_CLIP] } },
  non_image_attachment: { body: { images: [CSV_REF] } },
  empty_message: { body: { content: '' } },
  unknown_conversation: { unknownConversation: true },
  upstream_refusal: { modelDown: true },
  model_capability: { cannotHear: true, body: { audio: [VOICE_CLIP] } },
  busy_chat: { busy: true },
}

/** Pairs this daemon cannot make fail together, with the reason (checks.md: the corpus says so). */
const NOT_COMBINABLE: Record<string, string> = {
  'so-002': 'forced generation refuses only through the media port (d.media), which the test daemon has none of',
  'so-003': 'forced generation refuses only through the media port (d.media), which the test daemon has none of',
  'so-008': 'the empty-message check counts images, so a send carrying a non-image attachment is never empty',
}

async function sendFailing(rtmd: RtmdDaemon, fx: Fixtures, checks: Exclude<Check, 'forced_generation'>[]): Promise<{ status: number; body: unknown }> {
  const parts = checks.map((check) => FAILURES[check])
  const body: Record<string, unknown> = { content: 'A question', ...Object.assign({}, ...parts.map((part) => part.body ?? {})) }
  const convId = parts.some((part) => part.unknownConversation) ? 'rtmd-unknown-conversation' : await fx.conversation()
  let release: (() => Promise<void>) | null = null
  if (parts.some((part) => part.busy)) release = (await fx.pausedTurn(convId, `busy-${checks.join('-')}`)).release
  rtmd.model.up = !parts.some((part) => part.modelDown)
  rtmd.model.hears = !parts.some((part) => part.cannotHear)
  try {
    const headers = parts.some((part) => part.overCap) ? { 'content-length': String(SEND_BODY_CAP + 1) } : undefined
    const res = await rtmd.call(HOST, `/api/v1/conversations/${convId}/messages`, { method: 'POST', body, headers })
    if ((res.headers.get('content-type') ?? '').startsWith('text/event-stream')) {
      await new SseReader(res).rest()
      return { status: res.status, body: 'stream' }
    }
    return { status: res.status, body: await res.json() }
  } finally {
    rtmd.model.up = true
    rtmd.model.hears = true
    await release?.()
  }
}

test('RTMD-C-005.1 contract:rtmd-send-refusal-order: each adjacent pair of send checks is answered by the earlier check, as the vector judge orders them', async (t) => {
  const rtmd = await Daemon.boot(t)
  const fx = new Fixtures(rtmd)
  const wrong: string[] = []
  for (const vector of rtmdCases('rtmd_send_refusal_order')) {
    const failing = (vector.input as { failing: Check[] }).failing
    if (failing.length === 0 || NOT_COMBINABLE[vector.id]) continue
    const expected = sendRefusalOrder({ failing }).answeredBy as Exclude<Check, 'forced_generation'>
    const single = await sendFailing(rtmd, fx, [expected])
    const combined = await sendFailing(rtmd, fx, failing as Exclude<Check, 'forced_generation'>[])
    assert.notEqual(single.body, 'stream', `${expected} alone was not refused`)
    if (JSON.stringify(combined) !== JSON.stringify(single)) wrong.push(`${vector.id} ${failing.join('+')}: answered ${JSON.stringify(combined)}, ${expected} alone answers ${JSON.stringify(single)}`)
  }
  assert.deepEqual(wrong, [])
  assert.deepEqual(Object.keys(NOT_COMBINABLE).sort(), ['so-002', 'so-003', 'so-008'], 'only these pairs are reported as not combinable here')
})

/** Sends `head` and optionally body chunks on a socket of its own; resolves with the status and how many bytes went. */
function rawSend(rtmd: RtmdDaemon, path: string, headers: Record<string, string>, chunks: AsyncIterable<Buffer> | null): Promise<{ status: number; body: string; written: number }> {
  return new Promise((resolve) => {
    let written = 0
    const req = request(`${rtmd.origin}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, signal: AbortSignal.timeout(20_000) }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => {
        body += chunk
      })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, written }))
    })
    req.on('error', (error) => resolve({ status: 0, body: String(error), written }))
    req.flushHeaders()
    if (!chunks) return
    void (async () => {
      for await (const chunk of chunks) {
        if (req.destroyed || req.writableEnded) return
        if (!req.write(chunk)) await new Promise((go) => req.once('drain', go))
        written += chunk.length
      }
      req.end()
    })()
  })
}

test('RTMD-C-005.3 contract:rtmd-send-body-cap: a declared length over the cap is refused 413 before any body byte, a chunked body is cut off past the cap, and a body at the cap is not refused for size', async (t) => {
  const rtmd = await Daemon.boot(t)
  const fx = new Fixtures(rtmd)
  const cap = rtmdValue('rtmd.send_body_max_bytes')
  assert.equal(cap, SEND_BODY_CAP)
  const id = await fx.conversation()
  const path = `/api/v1/conversations/${id}/messages`
  const before = fx.storeView(id)
  const declared = await rawSend(rtmd, path, { 'content-length': String(cap + 1), authorization: '' }, null)
  assert.equal(declared.status, 413, declared.body)
  assert.equal(JSON.parse(declared.body).error.code, 'payload_too_large')
  assert.equal(declared.written, 0)
  const chunk = Buffer.alloc(1024 * 1024, 0x61)
  async function* pastTheCap() {
    yield Buffer.from('{"content":"')
    for (let sent = 0; sent <= cap + 4 * chunk.length; sent += chunk.length) yield chunk
  }
  const chunked = await rawSend(rtmd, path, { 'transfer-encoding': 'chunked' }, pastTheCap())
  if (chunked.status !== 0) {
    assert.equal(chunked.status, 413)
    assert.equal(JSON.parse(chunked.body).error.code, 'payload_too_large')
  }
  assert.ok(chunked.written <= cap + 8 * chunk.length, `the upload went on being read: ${chunked.written} bytes for a cap of ${cap}`)
  assert.deepEqual(fx.storeView(id), before, 'a refused upload stores nothing')
  // A length declared at the cap is read, not refused for size (answered in process: the declared length is what the
  // cap check reads).
  const atCap = await rtmd.call(HOST, path, { method: 'POST', body: { content: 'At the cap' }, headers: { 'content-length': String(cap) } })
  assert.equal(atCap.status, 200, `a length at the cap was refused: ${atCap.status}`)
  await new SseReader(atCap).rest()
})

test('RTMD-C-005.4 flow:rtmd-send-stream: meta with id 0 names the stored question and reply, then the scripted frames with increasing ids, equal to the recorded stream', async (t) => {
  const rtmd = await Daemon.boot(t)
  const fx = new Fixtures(rtmd)
  const id = await fx.conversation()
  const res = await rtmd.call(HOST, `/api/v1/conversations/${id}/messages`, { method: 'POST', body: { content: 'Count to six' } })
  const frames = await new SseReader(res).rest()
  const [meta] = frames as { event: string; id: string; data: { userMessageId: string; assistantMessageId: string } }[]
  assert.equal(meta.event, 'meta')
  assert.equal(meta.id, '0')
  assert.deepEqual(rtmd.db.getMessages(id).map((m) => m.id), [meta.data.userMessageId, meta.data.assistantMessageId])
  const ids = numbered(frames).map((frame) => Number(frame.id))
  assert.ok(ids.every((n, i) => i === 0 || n > ids[i - 1]), `ids not increasing: ${ids}`)
  const recorded = readCorpus('chat').cases.find((c) => c.id === 'ch-send-stream')
  assert.ok(recorded)
  const verdict = judgeReplay(recorded, { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? '' }, frames }, { '<origin>': rtmd.origin })
  assert.equal(verdict.reason, 'equal', verdict.differences.join('; '))
})

test('RTMD-C-005.5 flow:rtmd-concurrent-sends: of two sends started together, one streams and the other gets 409 generation_in_flight, in 20 rounds', async (t) => {
  const rtmd = await Daemon.boot(t)
  const fx = new Fixtures(rtmd)
  for (let round = 0; round < 20; round++) {
    const id = await fx.conversation()
    const pause = `concurrent-${round}`
    rtmd.engine.next('turn', { steps: pausedSteps(pause) })
    const send = () => rtmd.call(HOST, `/api/v1/conversations/${id}/messages`, { method: 'POST', body: { content: `Round ${round}` } })
    const answers = await Promise.all([send(), send()])
    const streams = answers.filter((res) => (res.headers.get('content-type') ?? '').startsWith('text/event-stream'))
    const refused = answers.filter((res) => res.status === 409)
    assert.equal(streams.length, 1, `round ${round}: ${answers.map((res) => res.status)}`)
    assert.equal(refused.length, 1)
    assert.equal(((await refused[0].json()) as { error: { code: string } }).error.code, 'generation_in_flight')
    await rtmd.engine.reached(pause)
    rtmd.engine.release(pause)
    await new SseReader(streams[0]).rest()
    assert.deepEqual(rtmd.db.getMessages(id).map((m) => m.role), ['user', 'assistant'])
  }
})

test('RTMD-C-005.6 flow:rtmd-send-survives-close: a send whose response is closed after two frames finishes, stored complete and not stopped, and a viewer follows it to its end', async (t) => {
  const rtmd = await Daemon.boot(t)
  const fx = new Fixtures(rtmd)
  const id = await fx.conversation()
  rtmd.engine.next('turn', { steps: [{ text: 'One' }, { text: ' two' }, { pause: 'third' }, { text: ' three' }, { text: ' four.' }] })
  const abort = new AbortController()
  const res = await rtmd.call(HOST, `/api/v1/conversations/${id}/messages`, { method: 'POST', body: { content: 'Count' }, signal: abort.signal })
  const reader = new SseReader(res)
  const [meta] = await reader.take(2)
  await rtmd.engine.reached('third')
  reader.close()
  abort.abort()
  const replyId = (meta as { data: { assistantMessageId: string } }).data.assistantMessageId
  const viewer = await rtmd.call(HOST, `/api/v1/conversations/${id}/stream?run=${replyId}`)
  const following = new SseReader(viewer)
  rtmd.engine.release('third')
  const frames = await following.rest()
  assert.ok(frames.some((frame) => 'event' in frame && frame.event === 'done'), 'the viewer followed the turn to its end')
  const reply = rtmd.db.getMessage(replyId)
  assert.equal(reply?.content, 'One two three four.')
  assert.notEqual(reply?.stats.aborted, true)
})

test('RTMD-C-005.8 contract:rtmd-capability-refusals: a voice clip to a model that cannot hear gets 409 audio_unsupported, an image to an engine that withholds vision 400 vision_unavailable, nothing stored', async (t) => {
  const rtmd = await Daemon.boot(t)
  const fx = new Fixtures(rtmd)
  const id = await fx.conversation()
  rtmd.model.hears = false
  const deaf = await rtmd.json<{ error: { code: string } }>(HOST, `/api/v1/conversations/${id}/messages`, { method: 'POST', body: { audio: [VOICE_CLIP] } })
  assert.equal(deaf.status, 409)
  assert.equal(deaf.body.error.code, 'audio_unsupported')
  rtmd.model.hears = true
  rtmd.model.engineKind = 'turbollm-sdk'
  const blind = await rtmd.json<{ error: { code: string } }>(HOST, `/api/v1/conversations/${id}/messages`, { method: 'POST', body: { content: 'Look', images: [PNG_1X1] } })
  assert.equal(blind.status, 400)
  assert.equal(blind.body.error.code, 'vision_unavailable')
  assert.deepEqual(rtmd.db.getMessages(id), [])
  assert.deepEqual(fx.attachmentFiles(), [])
})

test('RTMD-C-005.10 RTMD-C-005.11 flow:rtmd-refused-send-stores-nothing: after every refusal the chat and its variant groups are unchanged, and but for the busy refusals no attachment file is added', async (t) => {
  const rtmd = await Daemon.boot(t)
  const fx = new Fixtures(rtmd)
  // Long enough to compact (the compaction_in_progress refusal), its last reply in a variant group of two.
  const chat = { convId: await fx.longChat() }
  await fx.regenerate(chat.convId)
  const send = (body: Record<string, unknown>, headers?: Record<string, string>) => rtmd.call(HOST, `/api/v1/conversations/${chat.convId}/messages`, { method: 'POST', body, headers })
  const withImage = { content: 'A question', images: [PNG_1X1] }
  const refusals: { name: string; busy?: boolean; make: () => Promise<Response> }[] = [
    { name: 'body_cap', make: () => send(withImage, { 'content-length': String(SEND_BODY_CAP + 1) }) },
    { name: 'non_string_fields', make: () => send({ ...withImage, content: 5 }) },
    { name: 'field_types', make: () => send({ ...withImage, textAttachments: 'x' }) },
    { name: 'reply_mode', make: () => send({ ...withImage, replyAudio: 'yes' }) },
    { name: 'voice_clips', make: () => send({ ...withImage, audio: [BAD_CLIP] }) },
    { name: 'clip_in_images', make: () => send({ images: [PNG_1X1, VOICE_CLIP] }) },
    { name: 'non_image_attachment', make: () => send({ images: [PNG_1X1, CSV_REF] }) },
    { name: 'empty_message', make: () => send({ content: ' ' }) },
    { name: 'upstream_refusal', make: async () => {
      rtmd.model.up = false
      try {
        return await send(withImage)
      } finally {
        rtmd.model.up = true
      }
    } },
    { name: 'model_capability', make: async () => {
      rtmd.model.hears = false
      try {
        return await send({ ...withImage, audio: [VOICE_CLIP] })
      } finally {
        rtmd.model.hears = true
      }
    } },
    { name: 'generation_in_flight', busy: true, make: async () => {
      const paused = await fx.pausedTurn(chat.convId, 'busy-turn')
      const before = fx.storeView(chat.convId)
      const res = await send(withImage)
      assert.deepEqual(fx.storeView(chat.convId), before, 'RTMD-C-005.10 generation_in_flight changed the chat')
      await paused.release()
      return res
    } },
    { name: 'compaction_in_progress', busy: true, make: async () => {
      const release = await fx.pausedCompaction(chat.convId, 'busy-compaction')
      const before = fx.storeView(chat.convId)
      const res = await send(withImage)
      assert.deepEqual(fx.storeView(chat.convId), before, 'RTMD-C-005.10 compaction_in_progress changed the chat')
      await release()
      return res
    } },
  ]
  // The busy refusals last: they save the attachment before refusing (RTMD-C-005.11 leaves that as today), which would
  // hide the negative control's new file.
  for (const refusal of [...refusals.filter((r) => !r.busy), 'control' as const, ...refusals.filter((r) => r.busy)]) {
    if (refusal === 'control') {
      const files = fx.attachmentFiles()
      const before = fx.storeView(chat.convId)
      await new SseReader(await send(withImage)).rest()
      assert.equal(fx.storeView(chat.convId).messages.length, before.messages.length + 2, 'negative control: an accepted send adds its rows')
      assert.equal(fx.attachmentFiles().length, files.length + 1, 'negative control: an accepted send adds its file')
      continue
    }
    const before = fx.storeView(chat.convId)
    const files = fx.attachmentFiles()
    const res = await refusal.make()
    assert.ok(res.status >= 400, `${refusal.name} was not refused: ${res.status}`)
    await res.text()
    if (refusal.busy) continue
    assert.deepEqual(fx.storeView(chat.convId), before, `RTMD-C-005.10 ${refusal.name} changed the chat`)
    assert.deepEqual(fx.attachmentFiles(), files, `RTMD-C-005.11 ${refusal.name} left a file`)
  }
})
