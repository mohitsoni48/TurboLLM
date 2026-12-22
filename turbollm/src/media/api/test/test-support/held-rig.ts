// The api-daemon of the held-request methods (checks.md contract:mgap-held-text, -held-other-model, -held-streams,
// -reload-failed): a real media daemon (media-daemon.ts) through the real createApp, so the credential middleware, the
// body cap and the single /v1 dispatcher all run; its chat engine is the engine probe (held-engine.ts) with keep-N 1 and
// the fixture models M and X in its library; test-backend shares the GPU. The swap modes are the harness's:
// `queue` (a test-backend job holds its render, queue phase running) and `gate` (gate-driver acquires through
// POST /api/v1/comfyui/acquire, no media job, queue phase idle). Effects are counted, never slept on: model process
// starts from the probe's starts.log, engine requests from its requests.log, queue phases from the queue snapshot.
import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import type { Config, Engine } from '../../../../config/config'
import type { ModelEntry } from '../../../../models/scanner'
import { Scanner } from '../../../../models/scanner'
import type { EventLog } from '../../../test/test-support/event-log'
import { modelPorts, type ModelStart } from '../../../test/test-support/gpu-stand-in'
import { eventually, turn } from '../../../test/test-support/gpu-rig'
import { bootMediaDaemon, type MediaDaemon, textToImage } from '../../../test/test-support/media-daemon'
import { IngressCaller } from '../../../test/test-support/store-access'
import { TestBackend } from '../../../test/test-support/test-backend'
import { ProbeEngine } from './held-engine'
import { WireRequest } from './held-wire-client'

export type SwapMode = 'queue' | 'gate'
export const SWAP_MODES: readonly SwapMode[] = ['queue', 'gate']

const ENGINE_ID = 'stand-in'
const CALL_DEADLINE_MS = 60_000

export interface HeldRigOptions {
  criterion: string
  /** Settings > ComfyUI gate toggle; on for a gate-mode run unless the test says otherwise. */
  gate: boolean
  /** `gateway.autoSwap`; on unless the run says otherwise. */
  autoSwap?: boolean
  /** The gateway's test seam (plan section 3, `BootOptions.gateway`): the keep-alive cadence and the engine-slot wait. */
  gateway?: { pingIntervalMs?: number; gateAcquireTimeoutMs?: number }
  /** The selected media backend: the test-backend (default), or the ComfyUI backend with no address set
   *  (contract:mgap-not-configured). */
  backend?: 'test' | 'comfyui'
  /** Load profile fields of every fixture model beside its pinned port (the slot-wait run's `parallel`). */
  modelProfile?: Record<string, unknown>
  configure?: (c: Config) => void
}

/** A swap in progress; `end` lets it go (the job's render is released, or the gate node releases). */
export interface Swap {
  mode: SwapMode
  jobId: string | null
  end(): Promise<void>
}

export class HeldRig {
  private readonly open: WireRequest[] = []
  private readonly callers: IngressCaller[] = []
  readonly log: EventLog

  private constructor(
    readonly opts: HeldRigOptions,
    readonly daemon: MediaDaemon,
    readonly engine: ProbeEngine,
    readonly backend: TestBackend,
  ) {
    this.log = daemon.subscribe()
  }

  static async boot(t: TestContext, opts: HeldRigOptions): Promise<HeldRig> {
    const engine = new ProbeEngine()
    mockLibrary(t, engine)
    const ports = await modelPorts(engine.models)
    const backend = new TestBackend()
    backend.sharesGpuWithChat = true
    const onComfyUi = opts.backend === 'comfyui'
    const daemon = await bootMediaDaemon({
      backends: onComfyUi ? undefined : { test: backend },
      backend: onComfyUi ? 'comfyui' : 'test',
      sharesGpu: true,
      comfyui: { enabled: opts.gate, url: '' },
      configure: (c) => configureEngine(c, engine, ports, opts),
      boot: opts.gateway ? { gateway: opts.gateway } : {},
    })
    const rig = new HeldRig(opts, daemon, engine, backend)
    t.after(async () => {
      for (const request of rig.open) if (!request.settled) request.abort()
      for (const caller of rig.callers) caller.close()
      await daemon.stop()
      engine.killLeftovers()
    })
    await rig.log.opened
    return rig
  }

  get models() {
    return this.engine.models
  }

  starts(): ModelStart[] {
    return this.engine.starts()
  }

  /** Loads `entry` through the Load the Models request and waits until the engine reports it running. */
  async loadModel(entry: ModelEntry): Promise<void> {
    const res = await this.post('/api/v1/engine/start', { modelKey: entry.key })
    assert.equal(res.status, 202, `${this.opts.criterion}: the load of ${entry.name} answered ${res.status} ${await res.text()}`)
    await this.waitLoaded(entry)
  }

  waitLoaded(entry: ModelEntry): Promise<void> {
    return eventually(() => {
      const st = this.daemon.deps.manager.status()
      return st.state === 'running' && st.model?.key === entry.key
    }, `${this.opts.criterion}: the engine reports ${entry.name} loaded`)
  }

  waitUnloaded(): Promise<void> {
    return eventually(() => {
      const state = this.daemon.deps.manager.status().state
      return state === 'stopped' || state === 'error'
    }, `${this.opts.criterion}: the engine reports the model unloaded`)
  }

  /** Resolves once the stand-in has recorded `count` model process starts. */
  waitStarts(count: number): Promise<void> {
    return eventually(() => this.starts().length >= count, `${this.opts.criterion}: ${count} model process starts`)
  }

  /** Swaps M out the way `mode` does, with M loaded, and returns once the engine reports it unloaded. */
  async swap(mode: SwapMode): Promise<Swap> {
    if (mode === 'queue') {
      this.backend.next({ holdBeforeStep: 0 })
      const answer = await this.daemon.client.submit(textToImage('swap'))
      assert.ok(answer.failure === null, `${this.opts.criterion}: the swap job was refused ${JSON.stringify(answer.body)}`)
      const jobId = answer.body.id
      await this.log.waitFor((e) => e.event === 'mgen.job' && e.data.id === jobId && e.data.stage === 'rendering', `${jobId} rendering`)
      await this.waitUnloaded()
      return {
        mode,
        jobId,
        end: async () => {
          this.backend.release(jobId)
          await this.log.waitForEnd(jobId)
        },
      }
    }
    await (await this.gateAcquire()).text()
    await this.waitUnloaded()
    return {
      mode,
      jobId: null,
      end: async () => {
        await (await this.gateRelease()).text()
      },
    }
  }

  /** `gate_acquire` as the gate node sends it. */
  gateAcquire(): Promise<Response> {
    return this.post('/api/v1/comfyui/acquire', {})
  }

  gateRelease(): Promise<Response> {
    return this.post('/api/v1/comfyui/release', {})
  }

  /** The queue phase of the parent queue snapshot. */
  async queuePhase(): Promise<string> {
    const snapshot = await this.daemon.client.queue()
    assert.equal(snapshot.status, 200, `${this.opts.criterion}: queue snapshot answered ${snapshot.status}`)
    return String((snapshot.body as unknown as { phase?: unknown }).phase)
  }

  /** Keeps every load `starting` (the probe's /health answers 503) until `releaseLoads`. */
  holdLoads(): void {
    this.engine.set({ holdLoads: true })
  }

  releaseLoads(): void {
    this.engine.set({ holdLoads: false })
  }

  /** The method's `reload: fail`: the next start of `entry` exits with a load error. */
  failLoadsOf(entry: ModelEntry): void {
    this.engine.set({ failModels: [entry.name] })
  }

  /** A POST to /v1 from loopback with no key, recorded on the wire. */
  v1(path: string, body: unknown, headers: Record<string, string> = {}): WireRequest {
    return this.call('POST', path, body, headers)
  }

  /** Any request from loopback with no key, recorded on the wire. */
  call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): WireRequest {
    const request = new WireRequest(this.daemon.origin, method, path, body, headers)
    this.open.push(request)
    return request
  }

  /** A remote-access credential with `capabilities`, on the remote-access ingress. */
  remoteCaller(capabilities: string[]): IngressCaller {
    const caller = IngressCaller.open(this.daemon, capabilities)
    this.callers.push(caller)
    return caller
  }

  /** Lets every step the daemon can take without new input run: two later answers from the daemon (a refusal of a held
   *  request is decided before either would be sent). */
  async checkpoint(): Promise<void> {
    await this.daemon.client.modelWait()
    await this.daemon.client.modelWait()
    await turn()
  }

  private post(path: string, body: unknown): Promise<Response> {
    return fetch(`${this.daemon.origin}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(CALL_DEADLINE_MS),
    })
  }
}

/** A chat completion body whose first user message is `marker`, so the probe's request log can tell it apart. */
export function chatBody(model: string, marker: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { model, messages: [{ role: 'user', content: marker }], ...extra }
}

/** A /v1/messages body whose first user message is `marker`. */
export function messagesBody(model: string, marker: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { model, max_tokens: 16, messages: [{ role: 'user', content: marker }], ...extra }
}

function configureEngine(c: Config, engine: ProbeEngine, ports: Record<string, number>, opts: HeldRigOptions): void {
  c.engines = [{ id: ENGINE_ID, name: ENGINE_ID, binPath: engine.bin, kind: 'llama-server', version: '', capabilities: { kvTypes: [], flags: [] }, addedAt: '' } as Engine]
  c.activeEngineId = ENGINE_ID
  c.gateway.autoSwap = opts.autoSwap ?? true
  c.gateway.keepN = 1
  c.autoLoadOnStart = false
  c.comfyui.reverseGate = false
  opts.configure?.(c)
  for (const model of Object.values(engine.models)) {
    c.modelProfiles[model.key] = { [ENGINE_ID]: { profile: { ...opts.modelProfile, port: ports[model.key] }, updatedAt: '' } } as Config['modelProfiles'][string]
  }
}

/** The model library holds exactly the fixture models; no file is scanned. */
function mockLibrary(t: TestContext, engine: ProbeEngine): void {
  const models = Object.values(engine.models)
  t.mock.method(Scanner.prototype, 'list', () => ({ models, scanning: false, lastScanAt: '' }))
  t.mock.method(Scanner.prototype, 'get', (key: string) => models.find((m) => m.key === key))
  t.mock.method(Scanner.prototype, 'rescan', () => Promise.resolve())
}
