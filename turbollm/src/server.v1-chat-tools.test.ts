// A whole tool turn over POST /v1/chat/completions, as OpenAI-protocol agents (opencode, pi, an SDK script) run it: the
// model asks for a tool, the client sends the conversation back with the result, and the model answers. The gateway
// passes this protocol through, but not untouched: it adds standing rules to the system message, asks the engine for a
// usage chunk and takes it back out of the stream. Here the REAL createApp and gateway sit between a client that builds
// its next request from the reply it got and an HTTP server that answers as llama-server does, so a lost id, a changed
// result or a chunk the client's loop cannot read fails here.
//
// The engine's replies follow a recording of a real one (test-support/fake-llama-server.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { callDeltas, delta, readCall, signal, startFakeLlamaServer, type Answer, type EngineMessage, type EngineRequest, type EngineToolCall, type TestScope } from './test-support/fake-llama-server'
import { createOneModelApp } from './test-support/v1-app'

const MODEL = 'qwen2.5-1.5b-instruct|Q8_0|1894532128'

interface Message { role: string; content: string | null; tool_calls?: EngineToolCall[]; tool_call_id?: string }

// ── What the engine says ────────────────────────────────────────────────────

const READ_PORT = readCall('tODtg9rHKdYlERhNVRWHr6Jf098kN7D6', 'src', '\\\\', 'port', '.ts')
const READ_A = readCall('EbdxudqZNhULqy7Y5ZKXpyYKJwpuWxWX', 'a', '.ts')
const READ_B = readCall('HfEWVUtlUOnrlEwHqw4ajLBFeKjIRoiF', 'my', ' notes', '.ts') // a fragment's leading space is part of the path

/** The app with one model loaded, whose engine answers with `answer` and records what it was sent. */
async function setUp(t: TestScope, answer: Answer) {
  const { url, requests } = await startFakeLlamaServer(t, answer)
  const { fromThisMachine } = createOneModelApp(url, { key: MODEL, name: 'Qwen2.5 1.5B' })

  const post = async (messages: Message[], stream: boolean): Promise<Response> => {
    const body = { model: MODEL, messages, tools: TOOLS, tool_choice: 'auto', parallel_tool_calls: true, stream }
    const res = await fromThisMachine({ path: '/v1/chat/completions', body })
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
function assertSentAsIs(sent: EngineMessage[], messages: Message[]): void {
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
  }, { name: 'TypeError' })

  assert.equal(data.length, written.length, 'the client got what was written, and nothing after it')
  assert.ok(!data.includes('[DONE]') && data.every((line) => (JSON.parse(line) as Chunk).choices[0].finish_reason === null))
})
