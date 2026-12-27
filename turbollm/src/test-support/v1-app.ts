// The REAL createApp and gateway for the tests of the public /v1 routes, on fake Deps: no engine process, no database
// and no telemetry. Requests go straight to the app (app.request), from whichever address a test says they come from.
import { createApp } from '../server'
import { defaultConfig, type Config, type ConfigStore } from '../config/config'
import type { Deps } from '../deps'
import { tmpDir } from './tmp'

export interface ApiRequest { path: string; body?: object; method?: string }
export type Caller = (request: ApiRequest, headers?: Record<string, string>) => Promise<Response>

export interface V1App {
  /** Sends requests as a client at `remoteAddress` that calls the daemon by `host` (an address and a port). */
  from: (remoteAddress: string, host: string) => Caller
  fromThisMachine: Caller
}

/** A ConfigStore that keeps `cfg` in memory. */
export function memoryStore(cfg: Config): ConfigStore {
  const dir = tmpDir('v1-app-')
  return { snapshot: () => cfg, read: () => cfg, update: (fn: (c: Config) => void) => fn(cfg), dir: () => dir } as unknown as ConfigStore
}

/** The parts of a Manager the gateway calls while a request runs, doing nothing. */
export const idleManager = {
  currentOpts: () => null,
  generationStart: () => {},
  generationEnd: () => {},
  setLiveGen: () => {},
  recordCompletion: () => {},
}

export function createV1App(deps: Pick<Deps, 'store' | 'registry' | 'scanner' | 'manager' | 'modelRouter'>): V1App {
  const app = createApp({
    version: 'test',
    db: new Proxy({}, { get: () => () => [] }),
    telemetry: { firstUse: () => {}, useFeature: () => {}, harnessFirstSeen: () => {} },
    ...deps,
  } as unknown as Deps)
  const from: V1App['from'] = (remoteAddress, host) => async ({ path, body, method = body ? 'POST' : 'GET' }, headers = {}) =>
    app.request(path, {
      method,
      headers: { Host: host, 'Content-Type': 'application/json', ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }, { incoming: { socket: { localPort: Number(host.split(':').at(-1)), remoteAddress, remotePort: 55555, remoteFamily: 'IPv4' } } } as never)
  return { from, fromThisMachine: from('127.0.0.1', '127.0.0.1:6996') }
}

/** The app with one model in the library, loaded and served by the engine at `engineUrl`. `routed` is every model id the
 *  router was asked for, in order. */
export function createOneModelApp(engineUrl: string, model: { key: string; name: string }, cfg: Config = defaultConfig()): V1App & { routed: string[] } {
  const routed: string[] = []
  const app = createV1App({
    store: memoryStore(cfg),
    scanner: { list: () => ({ models: [{ ...model, format: 'gguf' }], scanning: false, lastScanAt: '' }) },
    modelRouter: {
      targetEntry: () => undefined,
      loadedModelKeys: () => new Set([model.key]),
      route: async (id: string) => {
        routed.push(id)
        return { target: engineUrl }
      },
    },
    manager: { ...idleManager, status: () => ({ state: 'running', model }), target: () => engineUrl },
    registry: { list: () => ({ engines: [] }), active: () => ({ kind: 'llama-server' }), customSources: () => [] },
  } as unknown as Deps)
  return { ...app, routed }
}
