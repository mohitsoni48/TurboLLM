// The harness's chat-model (checks.md, Harness), at the engine Manager boundary: a daemon has no native engine in
// these tests, so the Manager of a test daemon is made to report one chat model loaded with recorded load options,
// and every unload (stopAndWait) and load (start, load, restart) any part of the daemon asks of it is recorded with
// its time instead of spawning a process. This is the "engine log" flow:mgen-forward-swap-sides reads. The mocks
// are node:test mocks of the test's context, so they are restored when the test ends.
import type { TestContext } from 'node:test'
import type { Config, Engine } from '../../../config/config'
import type { Manager, StartOpts, Status } from '../../../engines/manager'

export interface EngineEvent {
  kind: 'unload' | 'load'
  at: number
  /** The model key and load arguments of a load, or of the model an unload stopped. */
  model: string | null
  extraArgs: string[] | null
  /** How many progress events the host's backend had emitted when this happened (unload-before-render checks). */
  renderedSteps: number
}

/** The engine every chat model of these tests runs on. Never spawned: the probe stands in for its Manager. */
const CHAT_ENGINE: Engine = {
  id: 'fake-engine',
  name: 'Fake engine',
  binPath: '/nonexistent/fake-engine',
  kind: 'llama-server',
  version: '',
  capabilities: { kvTypes: [], flags: [] },
  addedAt: '',
}

/** Registers and selects the chat models' engine in `c`, as a daemon that loaded one of them would have it: the
 *  media host reloads a chat model after a render only while its engine is the selected one. */
export function selectChatEngine(c: Config): void {
  c.engines = [CHAT_ENGINE]
  c.activeEngineId = CHAT_ENGINE.id
}

/** Load options with a non-default context size, so a reload with default options would be visible. */
export function chatModelOptions(key: string, ctx: number): StartOpts {
  return {
    engine: CHAT_ENGINE,
    model: { key, name: key, path: `/models/${key}.gguf` },
    modelPath: `/models/${key}.gguf`,
    extraArgs: ['--ctx-size', String(ctx)],
  } as unknown as StartOpts
}

/** One daemon's Manager reporting `opts` loaded, recording every unload and load. */
export class ChatModelProbe {
  readonly events: EngineEvent[] = []
  private loaded: StartOpts | null
  private last: StartOpts

  private constructor(
    opts: StartOpts,
    private readonly renderedSteps: () => number,
  ) {
    this.loaded = opts
    this.last = opts
  }

  /** Makes `manager` report `opts` loaded for the rest of the test `t`. `renderedSteps` reads how far the render has
   *  gone when an unload or load happens. */
  static attach(t: TestContext, manager: Manager, opts: StartOpts, renderedSteps: () => number = () => 0): ChatModelProbe {
    const probe = new ChatModelProbe(opts, renderedSteps)
    t.mock.method(manager, 'status', (): Status => probe.status())
    t.mock.method(manager, 'currentOpts', () => probe.loaded)
    t.mock.method(manager, 'restartOpts', () => probe.last)
    t.mock.method(manager, 'target', () => null)
    t.mock.method(manager, 'stopAndWait', async () => probe.unload())
    t.mock.method(manager, 'start', async (next: StartOpts) => probe.load(next))
    t.mock.method(manager, 'load', async (next: StartOpts) => probe.load(next))
    t.mock.method(manager, 'restart', async () => probe.load(probe.last))
    return probe
  }

  /** The model loaded now, or null. */
  current(): StartOpts | null {
    return this.loaded
  }

  unloads(): EngineEvent[] {
    return this.events.filter((e) => e.kind === 'unload')
  }

  loads(): EngineEvent[] {
    return this.events.filter((e) => e.kind === 'load')
  }

  /** Resolves once `count` loads have been recorded, or fails at the deadline. */
  async waitForLoads(count: number, deadlineMs = 15_000): Promise<void> {
    const started = Date.now()
    while (this.loads().length < count) {
      if (Date.now() - started > deadlineMs) throw new Error(`chat-model: ${this.loads().length} of ${count} loads within ${deadlineMs} ms`)
      await new Promise((resolve) => setImmediate(resolve))
    }
  }

  private status(): Status {
    const model = this.loaded?.model ?? null
    return { state: model ? 'running' : 'stopped', err: null, port: model ? 8081 : 0, pid: model ? 4242 : 0, model, loadElapsedMs: 0 }
  }

  private unload(): void {
    this.events.push(this.event('unload', this.loaded))
    this.loaded = null
  }

  private load(next: StartOpts): void {
    this.events.push(this.event('load', next))
    this.loaded = next
    this.last = next
  }

  private event(kind: EngineEvent['kind'], opts: StartOpts | null): EngineEvent {
    return {
      kind,
      at: Date.now(),
      model: opts?.model.key ?? null,
      extraArgs: opts ? [...opts.extraArgs] : null,
      renderedSteps: this.renderedSteps(),
    }
  }
}
