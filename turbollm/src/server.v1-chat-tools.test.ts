// A whole tool turn over POST /v1/chat/completions, as OpenAI-protocol agents (opencode, pi, an SDK script) run it: the
// model asks for a tool, the client sends the conversation back with the result, and the model answers. The gateway
// passes this protocol through, but not untouched: it adds standing rules to the system message, asks the engine for a
// usage chunk and takes it back out of the stream. Here the REAL createApp and gateway sit between a client that builds
// its next request from the reply it got and an HTTP server that answers as llama-server does, so a lost id, a changed
// result or a chunk the client's loop cannot read fails here.
//
// The engine's replies follow a recording: llama.cpp b9608 running Qwen2.5-1.5B-Instruct Q8_0, asked by the official
// OpenAI SDK to read these files.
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
interface ToolCall { id: string; type: string; function: { name: string; arguments: string } }
interface Message { role: string; content: string | null; tool_calls?: ToolCall[]; tool_call_id?: string }
interface EngineRequest { model: string; stream?: boolean; stream_options?: Json; messages: Message[]; tools: unknown; tool_choice?: unknown; parallel_tool_calls?: unknown }

// ── What the engine says ────────────────────────────────────────────────────

/** A call as llama-server streams it: the name with the first fragment, then the arguments a token at a time. */
interface EngineCall { id: string; name: string; fragments: string[] }
type EngineReply = { calls: EngineCall[] } | { text: string }

const readOf = (id: string, ...file: string[]): EngineCall => ({ id, name: 'Read', fragments: ['{', '"', 'file', '_path', '":', ' "', 'C', ':\\\\', 'repo', '\\\\', ...file, '"}'] })
const READ_PORT = readOf('tODtg9rHKdYlERhNVRWHr6Jf098kN7D6', 'src', '\\\\', 'port', '.ts')
const READ_A = readOf('EbdxudqZNhULqy7Y5ZKXpyYKJwpuWxWX', 'a', '.ts')
const READ_B = readOf('HfEWVUtlUOnrlEwHqw4ajLBFeKjIRoiF', 'my', ' notes', '.ts') // a fragment's leading space is part of the path
const asMessage = ({ id, name, fragments }: EngineCall): ToolCall => ({ type: 'function', function: { name, arguments: fragments.join('') }, id })

const CHUNK = { created: 1798286129, id: 'chatcmpl-wDha1L9HAJ0Wn2rOMT3P6Hz2K7sYuGY7', model: 'qwen2.5-1.5b-instruct-q8_0.gguf', object: 'chat.completion.chunk' }
const chunk = (choices: unknown[], rest: Json = {}) => `data: ${JSON.stringify({ choices, ...CHUNK, ...rest })}\n\n`
const delta = (d: Json, finish_reason: string | null = null) => chunk([{ finish_reason, index: 0, delta: d }])
const callDeltas = ({ id, name, fragments: [first, ...rest] }: EngineCall, index: number) => [
  delta({ tool_calls: [{ index, id, type: 'function', function: { name, arguments: first } }] }),
  ...rest.map((args) => delta({ tool_calls: [{ index, function: { arguments: args } }] })),
]
const USAGE = { completion_tokens: 34, prompt_tokens: 403, total_tokens: 437 }

function writeReply(res: ServerResponse, reply: EngineReply, body: EngineRequest): void {
  const finish_reason = 'calls' in reply ? 'tool_calls' : 'stop'
  if (!body.stream) {
    const message = 'calls' in reply ? { role: 'assistant', content: '', tool_calls: reply.calls.map(asMessage) } : { role: 'assistant', content: reply.text }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ choices: [{ finish_reason, index: 0, message }], ...CHUNK, object: 'chat.completion', usage: USAGE }))
    return
  }
  res.setHeader('Content-Type', 'text/event-stream')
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
  const dir = tmpDir('v1-chat-tools-')
  const app = createApp({
    version: 'test',
    store: { snapshot: () => cfg, read: () => cfg, update: (fn: (c: typeof cfg) => void) => fn(cfg), dir: () => dir },
    db: new Proxy({}, { get: () => () => [] }),
    telemetry: { firstUse: () => {}, useFeature: () => {}, harnessFirstSeen: () => {} },
    scanner: { list: () => ({ models: [{ key: MODEL, name: 'Qwen2.5 1.5B', format: 'gguf' }], scanning: false, lastScanAt: '' }) },
    modelRouter: { targetEntry: () => undefined, loadedModelKeys: () => new Set([MODEL]), route: async () => ({ target: url }) },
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

  const post = async (messages: Message[], stream: boolean): Promise<Response> => {
    const res = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: { Host: '127.0.0.1:6996', 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: MODEL, messages, tools: TOOLS, tool_choice: 'auto', parallel_tool_calls: true, stream }),
    }, { incoming: { socket: { localPort: 6996, remoteAddress: '127.0.0.1', remotePort: 55555, remoteFamily: 'IPv4' } } } as never)
    assert.equal(res.status, 200)
    return res
  }
  return { requests, post }
}

// ── What the client sends and reads ─────────────────────────────────────────

const SYSTEM: Message = { role: 'system', content: 'You are a coding assistant.' }
const TOOLS = [{
  type: 'function',
  function: {
    name: 'Read',
    description: 'Read a file from disk.',
    parameters: {
      type: 'object',
      properties: { file_path: { type: 'string', description: 'Absolute path' }, limit: { type: 'integer', minimum: 1 } },
      required: ['file_path'],
      additionalProperties: false,
    },
  },
}]

interface Delta { role?: string; content?: string | null; tool_calls?: { index: number; id?: string; type?: string; function: { name?: string; arguments: string } }[] }
interface Chunk { choices: { index: number; delta: Delta; finish_reason: string | null }[] }
interface Reply { message: Message; finish_reason: string }

/** The stream's data lines one at a time, as they arrive. */
async function* liveData(res: Response): AsyncGenerator<string> {
  assert.match(res.headers.get('content-type') ?? '', /^text\/event-stream/)
  let buf = ''
  for await (const text of res.body!.pipeThrough(new TextDecoderStream())) {
    buf += text
    const frames = buf.split('\n\n')
    buf = frames.pop()!
    for (const frame of frames) {
      assert.match(frame, /^data: /)
      yield frame.slice('data: '.length)
    }
  }
  assert.equal(buf, '', 'the stream ends on a whole event')
}

/** The reply as an OpenAI client assembles it: every chunk's `choices[0].delta` is read, and calls grow by index. */
function assemble(data: string[]): Reply {
  assert.equal(data.at(-1), '[DONE]')
  const message: Message = { role: '', content: null }
  let finish_reason: string | null = null
  for (const line of data.slice(0, -1)) {
    const { choices } = JSON.parse(line) as Chunk
    assert.equal(choices.length, 1, `a chunk that breaks the client's choices[0].delta loop: ${line}`)
    const [{ delta: d, finish_reason: reason }] = choices
    if (d.role) message.role = d.role
    if (d.content != null) message.content = (message.content ?? '') + d.content
    for (const part of d.tool_calls ?? []) {
      const calls = (message.tool_calls ??= [])
      if (part.id) {
        assert.equal(part.index, calls.length, 'calls are numbered in order')
        calls.push({ id: part.id, type: part.type!, function: { name: part.function.name!, arguments: '' } })
      }
      calls[part.index].function.arguments += part.function.arguments
    }
    finish_reason = reason ?? finish_reason
  }
  assert.ok(finish_reason, 'the reply says why it stopped')
  return { message, finish_reason }
}

async function readReply(res: Response, stream: boolean): Promise<Reply> {
  if (!stream) {
    const { choices: [{ message, finish_reason }] } = (await res.json()) as { choices: Reply[] }
    return { message, finish_reason }
  }
  const data: string[] = []
  for await (const line of liveData(res)) data.push(line)
  return assemble(data)
}

const called = (message: Message) => message.tool_calls?.map((c) => [c.id, c.function.name, JSON.parse(c.function.arguments) as unknown])
const resultOf = (id: string, content: string): Message => ({ role: 'tool', tool_call_id: id, content })

/** The engine was sent the client's own messages: only the system message may have grown, by the gateway's rules. */
function assertSentAsIs(sent: Message[], messages: Message[]): void {
  assert.equal(sent[0].role, 'system')
  assert.ok(sent[0].content!.startsWith(SYSTEM.content!), 'the client\'s system prompt comes first')
  assert.deepEqual(sent.slice(1), messages.slice(1))
}

// ── The turn ────────────────────────────────────────────────────────────────

const hasResult = (body: EngineRequest) => body.messages.some((m) => m.role === 'tool')

for (const stream of [true, false]) {
  const how = stream ? 'streamed' : 'not streamed'

  test(`a tool turn, ${how}: the call reaches the client whole, its result reaches the model as that call's, and the answer comes back`, async (t) => {
    const { requests, post } = await setUp(t, (body) => hasResult(body) ? { text: 'The port number is 4312.' } : { calls: [READ_PORT] })
    const ask: Message[] = [SYSTEM, { role: 'user', content: 'Which port does C:\\repo\\src\\port.ts use?' }]

    const call = await readReply(await post(ask, stream), stream)

    assert.deepEqual(called(call.message), [[READ_PORT.id, 'Read', { file_path: 'C:\\repo\\src\\port.ts' }]])
    assert.equal(call.finish_reason, 'tool_calls', 'any other reason and the client ends the turn without running the tool')

    const withResult = [...ask, call.message, resultOf(READ_PORT.id, '     1\texport const PORT = 4312\n')]
    const answer = await readReply(await post(withResult, stream), stream)

    assert.deepEqual(answer, { message: { role: 'assistant', content: 'The port number is 4312.' }, finish_reason: 'stop' })

    assert.equal(requests.length, 2)
    assertSentAsIs(requests[0].messages, ask)
    assertSentAsIs(requests[1].messages, withResult)
    // The model is offered the tools again with the result, or it could not make a second call.
    for (const { tools, tool_choice, parallel_tool_calls } of requests) {
      assert.deepEqual({ tools, tool_choice, parallel_tool_calls }, { tools: TOOLS, tool_choice: 'auto', parallel_tool_calls: true })
    }
  })

  test(`two calls in one reply, ${how}: each result, a failed one too, goes back to its own call`, async (t) => {
    const { requests, post } = await setUp(t, (body) => hasResult(body) ? { text: 'Only my notes.ts exists.' } : { calls: [READ_A, READ_B] })
    const ask: Message[] = [SYSTEM, { role: 'user', content: 'Read a.ts and my notes.ts.' }]

    const calls = await readReply(await post(ask, stream), stream)

    assert.deepEqual(called(calls.message), [
      [READ_A.id, 'Read', { file_path: 'C:\\repo\\a.ts' }],
      [READ_B.id, 'Read', { file_path: 'C:\\repo\\my notes.ts' }],
    ])
    assert.equal(calls.finish_reason, 'tool_calls')

    // Finished in the other order. This protocol has no error flag: a failure is only the result's text.
    const withResults = [...ask, calls.message, resultOf(READ_B.id, 'export const b = 2'), resultOf(READ_A.id, 'Error: ENOENT: no such file')]
    await readReply(await post(withResults, stream), stream)

    assertSentAsIs(requests[1].messages, withResults)
  })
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

  const data: string[] = []
  for await (const line of liveData(await post([SYSTEM, { role: 'user', content: 'Read port.ts.' }], true))) {
    data.push(line)
    if (line.includes('"name":"Read"')) clientSawTheCall.give()
  }
  assert.deepEqual(called(assemble(data).message), [[READ_PORT.id, 'Read', { file_path: 'C:\\repo\\src\\port.ts' }]])
})

test('an engine that dies while writing a call breaks the client\'s stream, and never ends it as a whole reply', { timeout: 10_000 }, async (t) => {
  const written = callDeltas(READ_PORT, 0).slice(0, 9) // cut inside the path
  const clientHasThemAll = signal()
  const { post } = await setUp(t, async (_body, res) => {
    res.setHeader('Content-Type', 'text/event-stream')
    for (const line of written) res.write(line)
    await clientHasThemAll.given
    res.destroy()
    return null
  })

  const data: string[] = []
  await assert.rejects(async () => {
    for await (const line of liveData(await post([SYSTEM, { role: 'user', content: 'Read port.ts.' }], true))) {
      data.push(line)
      if (data.length === written.length) clientHasThemAll.give()
    }
  }, { name: 'TypeError', message: 'terminated' })

  assert.equal(data.length, written.length, 'the client got what was written, and nothing after it')
  assert.ok(!data.includes('[DONE]') && data.every((line) => (JSON.parse(line) as Chunk).choices[0].finish_reason === null))
})
