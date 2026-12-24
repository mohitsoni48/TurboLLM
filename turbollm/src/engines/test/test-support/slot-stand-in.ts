// The stand-in engine of gpu-guard-split checks.md (Harness): a real engine Manager over a stand-in llama-server
// process that answers readiness and the slot save and restore, with the guard built over it by the builder. The
// stand-in records every spawn and every slot request in files of its folder and reads control.json on each request,
// so a test can hold readiness, script the save and restore answers, or slow the stop. A POSIX shell wrapper starts
// it, so a test using it skips on Windows.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { ConfigStore, type Engine } from '../../../config/config'
import { freePort } from '../../../test-support/stand-in-engine'
import { tmpDir } from '../../../test-support/tmp'
import { writeFileAtomicSync } from '../../../util/atomic-write'
import type { ComfyGuard, FetchImpl } from '../../comfy-guard'
import { Manager, type StartOpts } from '../../manager'
import { buildComfyGuard, processClock } from './comfy-guard-builder'

const STAND_IN_SOURCE = `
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
const note = (name, entry) => fs.appendFileSync(path.join(dir, name), JSON.stringify({ ...entry, at: Date.now() }) + '\\n')
note('spawns.log', { model, pid: process.pid })
const slot = (req, res, action) => {
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    note('slots.log', { model, action, filename: JSON.parse(body || '{}').filename })
    const answer = control()[action] || 'ok'
    if (answer === 'silent') return
    if (answer === 'drop') { req.socket.destroy(); return }
    res.writeHead(answer === 'ok' ? 200 : 500, { 'content-type': 'application/json' })
    res.end(answer === 'ok' ? '{"ok":true}' : '{"error":"slot failure"}')
  })
}
http.createServer((req, res) => {
  if (req.url === '/health') {
    const held = control().holdReadiness === true
    res.writeHead(held ? 503 : 200, { 'content-type': 'application/json' })
    res.end(held ? '{"error":{"message":"Loading model"}}' : '{"status":"ok"}')
    return
  }
  if (req.method === 'POST' && req.url === '/slots/0?action=save') return slot(req, res, 'save')
  if (req.method === 'POST' && req.url === '/slots/0?action=restore') return slot(req, res, 'restore')
  res.writeHead(404, { 'content-type': 'application/json' })
  res.end('{}')
}).listen(port, '127.0.0.1')
process.on('SIGTERM', () => setTimeout(() => process.exit(0), control().slowStopMs || 0))
`

export interface SlotControl {
  holdReadiness?: boolean
  save?: 'ok' | 'fail' | 'silent'
  restore?: 'ok' | 'fail' | 'drop'
  slowStopMs?: number
}

export interface SlotRequest {
  model: string
  action: 'save' | 'restore'
  filename: string
  at: number
}

export class SlotStandIn {
  readonly dir = tmpDir('tllm-gpgs-stand-in-')
  readonly bin = join(this.dir, 'llama-server')
  readonly engine: Engine
  readonly store: ConfigStore
  readonly manager: Manager
  readonly reports: Array<{ model: string; loaded: boolean }> = []
  guard!: ComfyGuard
  private isEngineRegistered = true

  private constructor() {
    writeFileAtomicSync(join(this.dir, 'stand-in.js'), STAND_IN_SOURCE)
    writeFileAtomicSync(this.bin, `#!/bin/sh\nexec "${process.execPath}" "${join(this.dir, 'stand-in.js')}" "$@"\n`, { mode: 0o755 })
    this.engine = { id: 'stand-in', name: 'Stand-in', binPath: this.bin, kind: 'llama-server', version: '1', capabilities: { kvTypes: [], flags: [] }, addedAt: '' } as Engine
    this.store = ConfigStore.load(join(this.dir, 'config.json'))
    this.store.update((c) => {
      c.engines = [this.engine]
      c.activeEngineId = this.engine.id
      c.comfyui.enabled = true
      c.comfyui.gatePath = '/comfyui/custom_nodes/turbollm_gate'
      c.comfyui.reverseGate = false
      c.comfyui.url = ''
      c.comfyui.cachePersist = false
    })
    this.manager = new Manager(this.store)
    this.manager.onLoadSettled = (ok, _err, opts) => this.reports.push({ model: opts.model.name, loaded: ok })
  }

  /** The stand-in with the guard built over it; every engine it starts is stopped when the test ends. */
  static build(t: TestContext, options: { cachePersist?: boolean; http?: FetchImpl } = {}): SlotStandIn {
    const standIn = new SlotStandIn()
    standIn.store.update((c) => {
      c.comfyui.cachePersist = options.cachePersist ?? false
    })
    standIn.guard = buildComfyGuard({
      store: standIn.store,
      manager: standIn.manager,
      http: options.http ?? ((url, init) => globalThis.fetch(url, init)),
      clock: processClock,
      stopPoolSlots: async () => {},
      autoTune: { isRunning: () => false, cancel: () => {} },
      swapLock: (fn) => fn(),
      engineLookup: (id) => (standIn.isEngineRegistered && id === standIn.engine.id ? standIn.engine : undefined),
      onReloaded: () => {},
    })
    t.after(async () => {
      standIn.guard.stop()
      await standIn.manager.stopAndWait({ force: true })
      standIn.killLeftovers()
    })
    return standIn
  }

  async model(name: string): Promise<StartOpts> {
    return {
      engine: this.engine,
      model: { key: `${name}|Q4_K_M|1`, name, quant: 'Q4_K_M', ctx: 4096, vision: false },
      modelPath: join(this.dir, `${name}.gguf`),
      extraArgs: ['-c', '4096', '--parallel', '1'],
      preferredPort: await freePort(),
    }
  }

  /** Loads `opts` the way the engine lifecycle does (the guard's pre-start check) and waits for its outcome. */
  load(opts: StartOpts, hooks: { beforeStart?: () => Promise<void>; beforeSpawn?: () => void } = {}): Promise<void> {
    return this.manager.load(opts, { beforeStart: () => this.guard.freeComfyUIBeforeLoad(), ...hooks })
  }

  /** Registers a second engine `id` (a stand-in binary path that is never run) and selects it, as an Engines switch
   *  does: the stand-in engine stays registered but is no longer the selected one. */
  selectOtherEngine(id: string): void {
    this.store.update((c) => {
      if (!c.engines.some((engine) => engine.id === id)) c.engines.push({ ...this.engine, id, name: `Other ${id}`, binPath: join(this.dir, `${id}-server`) })
      c.activeEngineId = id
    })
  }

  selectStandInEngine(): void {
    this.store.update((c) => {
      c.activeEngineId = this.engine.id
    })
  }

  /** The stand-in engine leaves the registry (an Engines Delete or an update that dropped it). */
  unregisterEngine(): void {
    this.isEngineRegistered = false
  }

  control(control: SlotControl): void {
    writeFileAtomicSync(join(this.dir, 'control.json'), JSON.stringify(control))
  }

  spawns(): Array<{ model: string; pid: number }> {
    return this.records('spawns.log')
  }

  slotRequests(): SlotRequest[] {
    return this.records('slots.log')
  }

  /** Every later engine spawn waits until the returned function is called (between the load gate and the spawn). */
  holdSpawns(): () => void {
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const remove = Manager.addStartListener(() => held)
    return () => {
      remove()
      release()
    }
  }

  private records<T>(name: string): T[] {
    const file = join(this.dir, name)
    if (!existsSync(file)) return []
    return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as T)
  }

  private killLeftovers(): void {
    for (const spawn of this.spawns()) {
      try {
        process.kill(spawn.pid, 'SIGKILL')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
      }
    }
  }
}

/** Resolves once `done` holds, checking on every turn of the event loop, failing after `ms`. */
export async function eventually(done: () => boolean, what: string, ms = 20_000): Promise<void> {
  const until = performance.now() + ms
  while (!done()) {
    if (performance.now() > until) throw new Error(`${what}: not reached within ${ms} ms`)
    await new Promise<void>((resolve) => setTimeout(resolve, 10))
  }
}
