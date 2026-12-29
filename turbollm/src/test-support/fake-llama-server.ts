// A local HTTP server that plays llama-server for the tests of the /v1 routes. `serveEngine` is the bare server;
// `startFakeLlamaServer` answers /v1/chat/completions in the shapes a real one sent: llama.cpp b9608 running
// Qwen2.5-1.5B-Instruct Q8_0, asked to read files with a tool. No network beyond loopback.
import { createServer, type RequestListener, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

type Json = Record<string, unknown>

/** The part of a test's context used here: what is started is closed when that test ends. */
export interface TestScope { after: (fn: () => unknown) => void }

/** Serves `handler` on a free loopback port until the test ends, and returns its URL. */
export async function serveEngine(t: TestScope, handler: RequestListener): Promise<string> {
  const server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  }))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

export interface EngineToolCall { id: string; type: string; function: { name: string; arguments: string } }
export interface EngineMessage { role: string; content?: string | null; tool_calls?: EngineToolCall[]; tool_call_id?: string }
/** What the gateway sends the engine. */
export interface EngineRequest {
  model: string
  stream?: boolean
  stream_options?: Json
  return_progress?: boolean
  messages: EngineMessage[]
  tools?: { type: string; function: { name: string; parameters: Json } }[]
  tool_choice?: unknown
  parallel_tool_calls?: unknown
}

/** A call as llama-server streams it: the name with the first fragment, then the arguments a token at a time. */
export interface EngineCall { id: string; name: string; fragments: string[] }
export type EngineReply = { calls: EngineCall[] } | { text: string }
/** What the engine replies, or null when it wrote to the response itself. */
export type Answer = (body: EngineRequest, res: ServerResponse) => EngineReply | Promise<null>

/** A Read of a file in C:\repo, cut up as the model's tokens were: the backslashes are split over fragments. */
export const readCall = (id: string, ...file: string[]): EngineCall =>
  ({ id, name: 'Read', fragments: ['{', '"', 'file', '_path', '":', ' "', 'C', ':\\\\', 'repo', '\\\\', ...file, '"}'] })

export const USAGE = { completion_tokens: 27, prompt_tokens: 272, total_tokens: 299 }
const REPLY = { created: 1798286129, id: 'chatcmpl-wDha1L9HAJ0Wn2rOMT3P6Hz2K7sYuGY7', model: 'qwen2.5-1.5b-instruct-q8_0.gguf' }

const chunk = (choices: unknown[], rest: Json = {}) => `data: ${JSON.stringify({ choices, ...REPLY, object: 'chat.completion.chunk', ...rest })}\n\n`
/** One streamed chunk, as the line the engine writes. */
export const delta = (d: Json, finish_reason: string | null = null) => chunk([{ finish_reason, index: 0, delta: d }])
/** The chunks of one call, the `index`th of its reply. */
export const callDeltas = ({ id, name, fragments: [first, ...rest] }: EngineCall, index: number) => [
  delta({ tool_calls: [{ index, id, type: 'function', function: { name, arguments: first } }] }),
  ...rest.map((args) => delta({ tool_calls: [{ index, function: { arguments: args } }] })),
]

function writeReply(res: ServerResponse, reply: EngineReply, body: EngineRequest): void {
  const finish_reason = 'calls' in reply ? 'tool_calls' : 'stop'
  if (!body.stream) {
    const message = 'calls' in reply
      ? { role: 'assistant', content: '', tool_calls: reply.calls.map((c) => ({ type: 'function', function: { name: c.name, arguments: c.fragments.join('') }, id: c.id })) }
      : { role: 'assistant', content: reply.text }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ choices: [{ finish_reason, index: 0, message }], ...REPLY, object: 'chat.completion', usage: USAGE }))
    return
  }
  res.setHeader('Content-Type', 'text/event-stream')
  // As a real one does, the progress and usage chunks come only when the request asks for them.
  if (body.return_progress) res.write(chunk([{ finish_reason: null, index: 0, delta: { role: 'assistant', content: null } }], { prompt_progress: { total: 272, cache: 0, processed: 272, time_ms: 9 } }))
  res.write(delta({ role: 'assistant', content: null }))
  for (const line of 'calls' in reply ? reply.calls.flatMap(callDeltas) : reply.text.split(/(?= )/).map((content) => delta({ content }))) res.write(line)
  res.write(delta({}, finish_reason))
  if (body.stream_options?.include_usage) res.write(chunk([], { usage: USAGE }))
  res.end('data: [DONE]\n\n')
}

/** An engine that answers with `answer`. `requests` is every request body it was sent, in order. */
export async function startFakeLlamaServer(t: TestScope, answer: Answer): Promise<{ url: string; requests: EngineRequest[] }> {
  const requests: EngineRequest[] = []
  const url = await serveEngine(t, async (req, res) => {
    let text = ''
    for await (const part of req) text += part
    const body = JSON.parse(text) as EngineRequest
    requests.push(body)
    const reply = await answer(body, res)
    if (reply) writeReply(res, reply, body)
  })
  return { url, requests }
}

/** A promise the client side resolves, so that the engine waits for what the client has seen and not for a time. */
export function signal(): { given: Promise<void>; give: () => void } {
  let give!: () => void
  const given = new Promise<void>((resolve) => { give = resolve })
  return { given, give }
}
