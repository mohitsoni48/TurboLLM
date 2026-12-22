// The harness's engine probe (checks.md, Harness): the parent's stand-in llama-server (gpu-stand-in.ts), whose script in
// its own folder is replaced by one that also records every request reaching a model process (path, method, model,
// the first user message as a marker, time) in requests.log, answers /v1/embeddings and an image path
// (/v1/images/generations, the "engine that also serves an image path" of contract:mgap-dispatch), and can hold every
// chat answer open (`holdChat`) so a test can occupy the engine slots. Readiness holds (`holdLoads`) and failing loads
// (`failModels`, the method's `reload: fail`) work as in the stand-in.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { StandInEngine, type EngineControl } from '../../../test/test-support/gpu-stand-in'
import { writeFileAtomicSync } from '../../../../util/atomic-write'

export const PROBE_REPLY = 'probe reply'

const PROBE_SOURCE = `
const http = require('http')
const fs = require('fs')
const path = require('path')
const dir = __dirname
const args = process.argv.slice(2)
if (!args.includes('-m')) { console.log('version: 1 (stand-in)'); process.exit(0) }
const port = Number(args[args.indexOf('--port') + 1])
const model = path.basename(args[args.indexOf('-m') + 1], '.gguf')
const control = () => {
  const file = path.join(dir, 'control.json')
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}
}
fs.appendFileSync(path.join(dir, 'starts.log'), JSON.stringify({ model, args, at: Date.now(), pid: process.pid }) + '\\n')
if ((control().failModels || []).includes(model)) { console.error('error loading model ' + model); process.exit(1) }
const record = (req, body) => {
  let marker = null
  try {
    const parsed = JSON.parse(body)
    const first = (parsed.messages || []).find((m) => m.role === 'user')
    marker = first ? (typeof first.content === 'string' ? first.content : JSON.stringify(first.content)) : (typeof parsed.input === 'string' ? parsed.input : null)
  } catch (e) { marker = null }
  fs.appendFileSync(path.join(dir, 'requests.log'), JSON.stringify({ path: req.url, method: req.method, model, marker, at: Date.now() }) + '\\n')
}
const chunk = (delta, finish) => 'data: ' + JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model,
  choices: [{ index: 0, delta, finish_reason: finish }] }) + '\\n\\n'
const whenChatFree = (go) => { if (control().holdChat === true) setTimeout(() => whenChatFree(go), 25); else go() }
const chat = (body, res) => whenChatFree(() => {
  const stream = body && JSON.parse(body).stream === true
  if (!stream) {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ id: 'c1', object: 'chat.completion', created: 1, model,
      choices: [{ index: 0, message: { role: 'assistant', content: ${JSON.stringify(PROBE_REPLY)} }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } }))
    return
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.write(chunk({ role: 'assistant', content: ${JSON.stringify(PROBE_REPLY)} }, null))
  res.write(chunk({}, 'stop'))
  res.end('data: [DONE]\\n\\n')
})
http.createServer((req, res) => {
  if (req.url === '/health') {
    const held = control().holdLoads === true
    res.writeHead(held ? 503 : 200, { 'content-type': 'application/json' })
    res.end(held ? '{"error":{"message":"Loading model"}}' : '{"status":"ok"}')
    return
  }
  if (req.url === '/props') {
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{}')
    return
  }
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    record(req, body)
    if (req.method === 'POST' && req.url.startsWith('/v1/chat/completions')) return chat(body, res)
    if (req.method === 'POST' && req.url.startsWith('/v1/embeddings')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', model, data: [{ object: 'embedding', index: 0, embedding: [0.25, 0.5] }], usage: { prompt_tokens: 1, total_tokens: 1 } }))
      return
    }
    if (req.method === 'POST' && req.url.startsWith('/v1/images/generations')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ created: 1, data: [{ b64_json: 'ZW5naW5l' }] }))
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{}')
  })
}).listen(port, '127.0.0.1')
process.on('SIGTERM', () => process.exit(0))
`

/** One request that reached a model process. `marker` is the first user message (or the embeddings input). */
export interface EngineRequest {
  path: string
  method: string
  model: string
  marker: string | null
  at: number
}

export interface ProbeControl extends EngineControl {
  /** While true, every chat answer waits (non-streaming and streaming alike), holding its engine slot. */
  holdChat?: boolean
}

/** The stand-in engine with the probe's script. */
export class ProbeEngine extends StandInEngine {
  private current: ProbeControl = {}

  constructor() {
    super()
    writeFileAtomicSync(join(this.dir, 'stand-in-engine.js'), PROBE_SOURCE)
  }

  /** Every request that reached a model process so far, in order. */
  requests(): EngineRequest[] {
    const log = join(this.dir, 'requests.log')
    if (!existsSync(log)) return []
    return readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as EngineRequest)
  }

  /** The requests carrying `marker`. */
  requestsMarked(marker: string): EngineRequest[] {
    return this.requests().filter((r) => r.marker === marker)
  }

  /** Changes part of the control file, keeping the rest. */
  set(change: ProbeControl): void {
    this.current = { ...this.current, ...change }
    this.control(this.current)
  }
}
