// The harness's chat-model fixture and process probe for the GPU hold tests (checks.md, Harness): a stand-in
// llama-server the daemon's real Manager spawns. On every spawn it appends `{model, args, at, pid}` to starts.log
// (each line is one model process start); it reads control.json on each request, so a test can hold readiness (a slow
// load the test ends, `holdLoads`), make a model's next load fail (`failModels`) or report a model that hears audio
// (`hearsAudio`, on /props). It answers /health and
// /v1/chat/completions (streaming and not) so a held chat turn gets a normal reply once the model is up. The engine
// registry's capability probes (`--version`, `--help`) are answered and exit; they are not model process starts.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ModelEntry } from '../../../models/scanner'
import { freePort } from '../../../test-support/stand-in-engine'
import { tmpDir } from '../../../test-support/tmp'
import { writeFileAtomicSync } from '../../../util/atomic-write'

export const STAND_IN_REPLY = 'stand-in reply'

/** The default stand-in llama-server script; an engine probe passes its own to the constructor. */
export const STAND_IN_SCRIPT = `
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
const chunk = (delta, finish) => 'data: ' + JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model,
  choices: [{ index: 0, delta, finish_reason: finish }] }) + '\\n\\n'
const answer = (req, res) => {
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    const stream = body && JSON.parse(body).stream === true
    if (!stream) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ id: 'c1', object: 'chat.completion', created: 1, model,
        choices: [{ index: 0, message: { role: 'assistant', content: ${JSON.stringify(STAND_IN_REPLY)} }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } }))
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(chunk({ role: 'assistant', content: ${JSON.stringify(STAND_IN_REPLY)} }, null))
    res.write(chunk({}, 'stop'))
    res.end('data: [DONE]\\n\\n')
  })
}
http.createServer((req, res) => {
  if (req.url === '/health') {
    const held = control().holdLoads === true
    res.writeHead(held ? 503 : 200, { 'content-type': 'application/json' })
    res.end(held ? '{"error":{"message":"Loading model"}}' : '{"status":"ok"}')
    return
  }
  if (req.url === '/props' && control().hearsAudio === true) {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"modalities":{"vision":true,"audio":true}}')
    return
  }
  if (req.method === 'POST' && req.url.startsWith('/v1/chat/completions')) return answer(req, res)
  res.writeHead(404, { 'content-type': 'application/json' })
  res.end('{}')
}).listen(port, '127.0.0.1')
process.on('SIGTERM', () => process.exit(0))
`

/** One model process start, as the stand-in recorded it. */
export interface ModelStart {
  model: string
  args: string[]
  at: number
  pid: number
}

export interface EngineControl {
  /** Models (file names without .gguf) whose next spawn exits at once with a load error. */
  failModels?: string[]
  /** While true, /health answers 503, so a load stays `starting` until the test clears it. */
  holdLoads?: boolean
  /** While true, /props reports the loaded model takes images and audio (modalities.ts), as a projector that hears
   *  does; otherwise /props is absent, as before. */
  hearsAudio?: boolean
}

/** The models of the GPU hold flows: M (the chat model), X (a second model) and a model whose load always fails. */
export interface FixtureModels {
  M: ModelEntry
  X: ModelEntry
  broken: ModelEntry
}

/** The stand-in engine's folder, binary and records. */
export class StandInEngine {
  readonly dir = tmpDir('tllm-mgen-gpu-engine-')
  readonly bin = join(this.dir, 'llama-server')
  readonly models: FixtureModels

  /** Writes `script` as this engine's llama-server, once: no one else writes it. */
  constructor(script = STAND_IN_SCRIPT) {
    writeFileAtomicSync(join(this.dir, 'stand-in-engine.js'), script)
    writeFileAtomicSync(this.bin, `#!/bin/sh\nexec "${process.execPath}" "${join(this.dir, 'stand-in-engine.js')}" "$@"\n`, { mode: 0o755 })
    this.models = { M: fixtureModel(this.dir, 'model-m'), X: fixtureModel(this.dir, 'model-x'), broken: fixtureModel(this.dir, 'broken-model') }
  }

  /** Every model process started so far, in order. */
  starts(): ModelStart[] {
    const log = join(this.dir, 'starts.log')
    if (!existsSync(log)) return []
    return readFileSync(log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as ModelStart)
  }

  /** Replaces the control file (temp file and rename, so the engine never reads half of it). */
  control(control: EngineControl): void {
    writeFileAtomicSync(join(this.dir, 'control.json'), JSON.stringify(control))
  }

  /** Stops every model process the stand-in started that is still alive (a test never leaves one behind). */
  killLeftovers(): void {
    for (const start of this.starts()) killIfAlive(start.pid)
  }
}

/** Ports pinned per model (stand-in-engine.ts freePort explains why a port is pinned). */
export async function modelPorts(models: FixtureModels): Promise<Record<string, number>> {
  const ports: Record<string, number> = {}
  for (const entry of Object.values(models)) ports[entry.key] = await freePort()
  return ports
}

/** The context size the flows load M with: not the default, so a reload with default options is visible. */
export const LOAD_OPTIONS_CTX = 12_288

/** Whether a start was made with context size `ctx` (`-c <ctx>` on the command line). */
export function startedWithCtx(start: ModelStart, ctx: number): boolean {
  const at = start.args.indexOf('-c')
  return at >= 0 && start.args[at + 1] === String(ctx)
}

function fixtureModel(dir: string, name: string): ModelEntry {
  return {
    key: `${name}|Q4_K_M|1`,
    name,
    path: join(dir, `${name}.gguf`),
    dir,
    format: 'gguf',
    sizeBytes: 1,
    sizeLabel: '1 B',
    arch: 'llama',
    quant: 'Q4_K_M',
    nativeCtx: 32_768,
    blockCount: 1,
    headCountKv: 1,
    headDim: 1,
    moe: false,
    expertCount: 0,
    nextnLayers: 0,
    vision: false,
    audio: false,
    mmprojPath: null,
    mmprojSizeBytes: 0,
    hasChatTemplate: true,
    reasoningEffort: false,
    embedding: false,
    incomplete: false,
    parseError: null,
  } as unknown as ModelEntry
}

function killIfAlive(pid: number): void {
  try {
    process.kill(pid, 'SIGKILL')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
  }
}
