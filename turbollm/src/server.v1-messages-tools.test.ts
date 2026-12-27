// A whole Claude Code tool turn over POST /v1/messages: the model asks for a tool, the client runs it and sends the
// conversation back with the result, and the model answers. The translation's parts are unit-tested in
// gateway/anthropic.test.ts; here the REAL createApp and gateway sit between a client that builds its next request from
// the reply it got, as Claude Code does, and an HTTP server that answers as llama-server does. So what breaks the turn
// (a lost id, a mangled path, a result matched to the wrong call) fails here even when each part looks right alone.
//
// The engine's replies follow a recording: llama.cpp b9608 running Qwen2.5-1.5B-Instruct Q8_0, asked to read these files.
// The chunk shapes and the way the arguments are cut up are the recorded ones, with the fields the gateway ignores left out.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createApp } from './server'
import { defaultConfig } from './config/config'
import type { Deps } from './deps'
import { tmpDir } from './test-support/tmp'

const MODEL = 'qwen2.5-1.5b-instruct|Q8_0|1894532128'

type Json = Record<string, unknown>
interface Block { type: string; id?: string; name?: string; input?: unknown; text?: string }
interface Reply { content: Block[]; stop_reason: string; usage: { input_tokens: number; output_tokens: number } }
interface EngineMessage { role: string; content?: unknown; tool_call_id?: string; tool_calls?: { id: string; type: string; function: { name: string; arguments: string } }[] }
interface EngineRequest { model: string; stream: boolean; stream_options?: Json; messages: EngineMessage[]; tools?: { type: string; function: { name: string; parameters: Json } }[] }

// ── What the engine says ────────────────────────────────────────────────────

/** A call as llama-server streams it: the name with the first fragment, then the arguments a token at a time. */
interface EngineCall { id: string; name: string; fragments: string[] }
type EngineReply = { calls: EngineCall[] } | { text: string }

const READ_PORT: EngineCall = {
  id: 'kdTHqZau5JKjVs1n7tL9UdxxBLUdoKuS',
  name: 'Read',
  // The backslashes of a Windows path are split over fragments, as the model's tokens were.
  fragments: ['{', '"', 'file', '_path', '":', ' "', 'C', ':\\\\', 'repo', '\\\\', 'src', '\\\\', 'port', '.ts', '"}'],
}
const PORT_PATH = 'C:\\repo\\src\\port.ts'
const readOf = (id: string, ...file: string[]): EngineCall => ({ id, name: 'Read', fragments: ['{', '"', 'file', '_path', '":', ' "', 'C', ':\\\\', 'repo', '\\\\', ...file, '"}'] })
const READ_A = readOf('lJcDznr16HEGiHvcWUVqi7XAcDRQEb1n', 'a', '.ts')
const READ_B = readOf('FTz1YggZrZHUAdXytlWxu1cx7Xw8VF5u', 'my', ' notes', '.ts') // a fragment's leading space is part of the path

const chunk = (choices: unknown[], rest: Json = {}) => `data: ${JSON.stringify({ choices, object: 'chat.completion.chunk', ...rest })}\n\n`
const delta = (d: Json, finish_reason: string | null = null) => chunk([{ finish_reason, index: 0, delta: d }])
const callDeltas = ({ id, name, fragments: [first, ...rest] }: EngineCall, index: number) => [
  delta({ tool_calls: [{ index, id, type: 'function', function: { name, arguments: first } }] }),
  ...rest.map((args) => delta({ tool_calls: [{ index, function: { arguments: args } }] })),
]
const USAGE = { prompt_tokens: 272, completion_tokens: 27 }

function writeReply(res: ServerResponse, reply: EngineReply, body: EngineRequest): void {
  const finish_reason = 'calls' in reply ? 'tool_calls' : 'stop'
  if (!body.stream) {
    const message = 'calls' in reply
      ? { role: 'assistant', content: '', tool_calls: reply.calls.map((c) => ({ type: 'function', function: { name: c.name, arguments: c.fragments.join('') }, id: c.id })) }
      : { role: 'assistant', content: reply.text }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ choices: [{ finish_reason, index: 0, message }], usage: USAGE }))
    return
  }
  res.setHeader('Content-Type', 'text/event-stream')
  res.write(chunk([{ finish_reason: null, index: 0, delta: { role: 'assistant', content: null } }], { prompt_progress: { total: 272, cache: 0, processed: 272, time_ms: 9 } }))
  res.write(delta({ role: 'assistant', content: null }))
  for (const line of 'calls' in reply ? reply.calls.flatMap(callDeltas) : reply.text.split(/(?= )/).map((content) => delta({ content }))) res.write(line)
  res.write(delta({}, finish_reason))
  if (body.stream_options?.include_usage) res.write(chunk([], { usage: USAGE }))
  res.end('data: [DONE]\n\n')
}

/** What the engine replies, or null when it wrote to the response itself. */
type Answer = (body: EngineRequest, res: ServerResponse) => EngineReply | Promise<null>

/** The app with one model loaded, whose engine answers with `answer` and records what it was sent. */
async function setUp(t: { after: (fn: () => unknown) => void }, answer: Answer) {
  const requests: EngineRequest[] = []
  const server = createServer(async (req, res) => {
    let text = ''
    for await (const part of req) text += part
    const body = JSON.parse(text) as EngineRequest
    requests.push(body)
    const reply = await answer(body, res)
    if (reply) writeReply(res, reply, body)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  }))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  const cfg = defaultConfig()
  const dir = tmpDir('v1-messages-tools-')
  const routed: string[] = []
  const app = createApp({
    version: 'test',
    store: { snapshot: () => cfg, read: () => cfg, update: (fn: (c: typeof cfg) => void) => fn(cfg), dir: () => dir },
    db: new Proxy({}, { get: () => () => [] }),
    telemetry: { firstUse: () => {}, useFeature: () => {}, harnessFirstSeen: () => {} },
    scanner: { list: () => ({ models: [{ key: MODEL, name: 'Qwen2.5 1.5B', format: 'gguf' }], scanning: false, lastScanAt: '' }) },
    modelRouter: {
      targetEntry: () => undefined,
      loadedModelKeys: () => new Set([MODEL]),
      route: async (model: string) => {
        routed.push(model)
        return { target: url }
      },
    },
    manager: {
      status: () => ({ state: 'running', model: { key: MODEL, name: 'Qwen2.5 1.5B' } }),
      target: () => url,
      currentOpts: () => null,
      generationStart: () => {},
      generationEnd: () => {},
      setLiveGen: () => {},
      recordCompletion: () => {},
    },
    registry: { list: () => ({ engines: [] }), active: () => ({ kind: 'llama-server' }), customSources: () => [] },
  } as unknown as Deps)

  const post = async (messages: unknown[], stream: boolean): Promise<Response> => {
    const res = await app.request('/v1/messages', {
      method: 'POST',
      headers: { Host: '127.0.0.1:6996', 'Content-Type': 'application/json', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: `claude-${MODEL}`, max_tokens: 1024, system: SYSTEM, tools: TOOLS, messages, stream }),
    }, { incoming: { socket: { localPort: 6996, remoteAddress: '127.0.0.1', remotePort: 55555, remoteFamily: 'IPv4' } } } as never)
    assert.equal(res.status, 200)
    return res
  }
  return { requests, routed, post }
}

// ── What the client sends and reads ─────────────────────────────────────────

const SYSTEM = [{ type: 'text', text: 'You are a coding assistant.', cache_control: { type: 'ephemeral' } }]
/** Claude Code's shapes: number limits a llama.cpp grammar cannot take, and Grep's parameter that is NAMED `pattern`. */
const TOOLS = [
  {
    name: 'Read',
    description: 'Read a file from disk.',
    input_schema: {
      type: 'object',
      properties: { file_path: { type: 'string' }, limit: { type: 'integer', exclusiveMinimum: 0, maximum: 9007199254740991 } },
      required: ['file_path'],
      additionalProperties: false,
    },
  },
  {
    name: 'Grep',
    description: 'Search file contents.',
    input_schema: { type: 'object', properties: { pattern: { type: 'string', minLength: 1 } }, required: ['pattern'], additionalProperties: false },
  },
]

interface StreamEvent { type: string; index?: number; content_block?: Block; delta?: Json; message?: Json; usage?: Reply['usage'] }

const parseEvent = (frame: string): StreamEvent => {
  const data = /^data: (.*)$/m.exec(frame)
  assert.ok(data, `an SSE frame with no data: ${frame}`)
  return JSON.parse(data[1]) as StreamEvent
}

/** The reply as an Anthropic client assembles it: a block's input is parsed only once the block is stopped. */
function assemble(events: StreamEvent[]): Reply {
  assert.equal(events[0]?.type, 'message_start')
  assert.equal(events.at(-1)?.type, 'message_stop', 'the message is ended')
  const content: Block[] = []
  let open: { block: Block; json: string } | null = null
  let end: StreamEvent | undefined
  for (const e of events.slice(1, -1)) {
    if (e.type === 'content_block_start') {
      assert.equal(open, null, 'one block at a time')
      assert.equal(e.index, content.length, 'blocks are numbered in order')
      open = { block: { ...e.content_block! }, json: '' }
    } else if (e.type === 'content_block_delta') {
      assert.ok(open && e.index === content.length, 'a delta belongs to the open block')
      if (e.delta!.type === 'input_json_delta') open.json += e.delta!.partial_json as string
      else open.block.text = (open.block.text ?? '') + (e.delta!.text as string)
    } else if (e.type === 'content_block_stop') {
      assert.ok(open && e.index === content.length, 'a stop belongs to the open block')
      if (open.block.type === 'tool_use') open.block.input = JSON.parse(open.json)
      content.push(open.block)
      open = null
    } else if (e.type === 'message_delta') {
      end = e
    } else {
      assert.equal(e.type, 'ping', `an unexpected event: ${JSON.stringify(e)}`)
    }
  }
  assert.equal(open, null, 'every block is stopped')
  assert.ok(end, 'the message says why it stopped')
  return { content, stop_reason: end.delta!.stop_reason as string, usage: end.usage! }
}

async function readReply(res: Response, stream: boolean): Promise<Reply> {
  if (!stream) return (await res.json()) as Reply
  assert.match(res.headers.get('content-type') ?? '', /^text\/event-stream/)
  return assemble((await res.text()).split('\n\n').filter((frame) => frame.trim()).map(parseEvent))
}

/** The next request's messages: the reply sent back as it came, then a user turn with the tools' results. */
const withResults = (messages: unknown[], reply: Reply, results: Json[]) =>
  [...messages, { role: 'assistant', content: reply.content }, { role: 'user', content: results }]

// ── The turn ────────────────────────────────────────────────────────────────

const isToolMessage = (m: EngineMessage) => m.role === 'tool'

for (const stream of [true, false]) {
  const how = stream ? 'streamed' : 'not streamed'

  test(`a tool turn, ${how}: the call reaches the client whole, its result reaches the model as that call's, and the answer comes back`, async (t) => {
    const { requests, routed, post } = await setUp(t, (body) =>
      body.messages.some(isToolMessage) ? { text: 'The port number is 4312.' } : { calls: [READ_PORT] })
    const ask = [{ role: 'user', content: [{ type: 'text', text: `Which port does ${PORT_PATH} use?`, cache_control: { type: 'ephemeral' } }] }]

    const call = await readReply(await post(ask, stream), stream)

    assert.deepEqual(call.content, [{ type: 'tool_use', id: READ_PORT.id, name: 'Read', input: { file_path: PORT_PATH } }])
    assert.equal(call.stop_reason, 'tool_use', 'any other reason and the client ends the turn without running the tool')
    assert.equal(call.usage.output_tokens, USAGE.completion_tokens)

    const result = '     1\texport const PORT = 4312\n'
    const answer = await readReply(await post(withResults(ask, call, [
      { type: 'tool_result', tool_use_id: call.content[0].id, content: [{ type: 'text', text: result }] },
    ]), stream), stream)

    assert.deepEqual(answer.content, [{ type: 'text', text: 'The port number is 4312.' }])
    assert.equal(answer.stop_reason, 'end_turn')

    assert.equal(requests.length, 2)
    const [first, second] = requests
    assert.deepEqual(first.messages.map((m) => m.role), ['system', 'user'])
    assert.deepEqual(second.messages.map((m) => m.role), ['system', 'user', 'assistant', 'tool'])
    const [, , asked, answered] = second.messages
    assert.equal(asked.tool_calls?.length, 1)
    assert.equal(asked.tool_calls[0].id, READ_PORT.id)
    assert.equal(asked.tool_calls[0].function.name, 'Read')
    assert.deepEqual(JSON.parse(asked.tool_calls[0].function.arguments), { file_path: PORT_PATH })
    assert.deepEqual(answered, { role: 'tool', tool_call_id: READ_PORT.id, content: result })
    assert.deepEqual(routed, [MODEL, MODEL], 'both requests go to the model behind the claude- id')

    // The model is offered the tools again with the result, or it could not make a second call.
    for (const { tools } of requests) {
      assert.deepEqual(tools?.map((tool) => [tool.type, tool.function.name, tool.function.parameters]), [
        ['function', 'Read', { type: 'object', properties: { file_path: { type: 'string' }, limit: { type: 'integer' } }, required: ['file_path'], additionalProperties: false }],
        ['function', 'Grep', { type: 'object', properties: { pattern: { type: 'string' } }, required: ['pattern'], additionalProperties: false }],
      ])
    }
  })

  test(`two calls in one reply, ${how}: each result, a failed one too, goes back to its own call`, async (t) => {
    const { requests, post } = await setUp(t, (body) =>
      body.messages.some(isToolMessage) ? { text: 'Only my notes.ts exists.' } : { calls: [READ_A, READ_B] })
    const ask = [{ role: 'user', content: 'Read a.ts and my notes.ts.' }]

    const calls = await readReply(await post(ask, stream), stream)

    assert.deepEqual(calls.content, [
      { type: 'tool_use', id: READ_A.id, name: 'Read', input: { file_path: 'C:\\repo\\a.ts' } },
      { type: 'tool_use', id: READ_B.id, name: 'Read', input: { file_path: 'C:\\repo\\my notes.ts' } },
    ])
    assert.equal(calls.stop_reason, 'tool_use')

    // Finished in the other order, with the user's next words in the same turn, as Claude Code sends them.
    await readReply(await post(withResults(ask, calls, [
      { type: 'tool_result', tool_use_id: READ_B.id, content: 'export const b = 2' },
      { type: 'tool_result', tool_use_id: READ_A.id, is_error: true, content: 'File does not exist.' },
      { type: 'text', text: 'Go on without the missing one.' },
    ]), stream), stream)

    const sent = requests[1].messages
    assert.deepEqual(sent.map((m) => m.role), ['system', 'user', 'assistant', 'tool', 'tool', 'user'], 'the results come right after the calls')
    assert.deepEqual(sent[2].tool_calls?.map((c) => [c.id, JSON.parse(c.function.arguments)]), [
      [READ_A.id, { file_path: 'C:\\repo\\a.ts' }],
      [READ_B.id, { file_path: 'C:\\repo\\my notes.ts' }],
    ])
    const resultOf = (id: string) => sent.filter((m) => m.tool_call_id === id).map((m) => m.content)
    assert.deepEqual(resultOf(READ_A.id), ['File does not exist.'])
    assert.deepEqual(resultOf(READ_B.id), ['export const b = 2'])
    assert.ok(String(sent[5].content).startsWith('Go on without the missing one.'))
  })
}

/** The stream's events one at a time, as they arrive. */
async function* liveEvents(res: Response): AsyncGenerator<StreamEvent> {
  let buf = ''
  for await (const text of res.body!.pipeThrough(new TextDecoderStream())) {
    buf += text
    const frames = buf.split('\n\n')
    buf = frames.pop()!
    for (const frame of frames) yield parseEvent(frame)
  }
}

/** A promise the client side resolves, so that the engine waits for what the client has seen and not for a time. */
function signal(): { given: Promise<void>; give: () => void } {
  let give!: () => void
  const given = new Promise<void>((resolve) => { give = resolve })
  return { given, give }
}

test('a streamed call reaches the client while the model is still writing it', { timeout: 10_000 }, async (t) => {
  const clientSawTheCall = signal()
  const [start, ...rest] = callDeltas(READ_PORT, 0)
  const { post } = await setUp(t, async (_body, res) => {
    res.setHeader('Content-Type', 'text/event-stream')
    res.write(start)
    await clientSawTheCall.given // held back until the client has the call's name: a buffering gateway never gets past this
    for (const line of rest) res.write(line)
    res.write(delta({}, 'tool_calls'))
    res.end('data: [DONE]\n\n')
    return null
  })

  const events: StreamEvent[] = []
  for await (const e of liveEvents(await post([{ role: 'user', content: 'Read port.ts.' }], true))) {
    events.push(e)
    if (e.type === 'content_block_start') {
      assert.equal(e.content_block?.name, 'Read')
      clientSawTheCall.give()
    }
  }
  assert.deepEqual(assemble(events).content.map((b) => b.input), [{ file_path: PORT_PATH }])
})

test('an engine that dies while writing a call ends the stream with an error, never with a call to run', { timeout: 10_000 }, async (t) => {
  const written = callDeltas(READ_PORT, 0).slice(0, 9) // cut inside the path
  const clientHasThemAll = signal()
  const { post } = await setUp(t, async (_body, res) => {
    res.setHeader('Content-Type', 'text/event-stream')
    for (const line of written) res.write(line)
    await clientHasThemAll.given
    res.destroy()
    return null
  })

  const events: StreamEvent[] = []
  for await (const e of liveEvents(await post([{ role: 'user', content: 'Read port.ts.' }], true))) {
    events.push(e)
    if (events.filter((seen) => seen.type === 'content_block_delta').length === written.length) clientHasThemAll.give()
  }

  const types = events.map((e) => e.type)
  assert.equal(types.at(-1), 'error')
  assert.ok(!types.includes('content_block_stop'), 'the half-written call is not closed as if it were whole')
  assert.ok(!types.includes('message_delta') && !types.includes('message_stop'), 'and the message does not end as a normal one')
})
