import type { Page } from '@playwright/test'
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { ModelEntry, ModelsList } from '@contract/models'
import type { EngineState, Status } from '@contract/status'

// Network mocks for the Models screen's Library tab. Like code-mocks.ts, only the endpoints the
// specs assert on are fulfilled here; every other call the app makes (settings, engines…) goes
// through to the daemon the e2e job runs on :6996. Typed from the daemon's own contract
// (src/contract), so a change to the response shape shows up as a type error in this file.

/** A complete, loadable GGUF entry as GET /api/v1/models lists it (models-routes.ts). Override only
 *  what a test is about. */
export function modelEntry(overrides: Partial<ModelEntry> & Pick<ModelEntry, 'key' | 'name'>): ModelEntry {
  return {
    path: `/models/${overrides.key}.gguf`,
    dir: '/models',
    format: 'gguf',
    sizeBytes: 4_920_000_000,
    sizeLabel: '4.6 GB',
    arch: 'llama',
    quant: 'Q4_K_M',
    nativeCtx: 131072,
    blockCount: 32,
    headCountKv: 8,
    moe: false,
    expertCount: 0,
    nextnLayers: 0,
    vision: false,
    audio: false,
    mmprojPath: null,
    hasChatTemplate: true,
    reasoningEffort: false,
    embedding: false,
    incomplete: false,
    parseError: null,
    loaded: false,
    hasProfile: false,
    benchTps: null,
    lastTps: null,
    liveTps: null,
    compatibleWithActiveEngine: true,
    mtime: '2026-07-24T10:00:00.000Z',
    ...overrides,
  }
}

/** Fulfills GET /api/v1/models with these entries. Call before `page.goto(...)`. */
export async function mockModelsList(page: Page, models: ModelEntry[]): Promise<void> {
  const list: ModelsList = { models, scanning: false, lastScanAt: '2026-07-24T10:00:00.000Z' }
  await page.route('**/api/v1/models', (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    return route.fulfill({ json: list })
  })
}

/** Refuses POST /api/v1/engine/start the way the daemon does (api/http.ts `err`): an HTTP error
 *  status with `{ error: { code, message } }`. */
export async function mockLoadRefused(page: Page, status: number, code: string, message: string): Promise<void> {
  await page.route('**/api/v1/engine/start', (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    return route.fulfill({ status, json: { error: { code, message } } })
  })
}

/** `lastScanAt` of the mocked list once the model runs. The list says `loaded: true` from `starting` on, so this is
 *  what tells the read that belongs to `running` from an earlier one that is still on its way. */
export const RUNNING_SCAN_AT = '2026-07-24T10:00:05.000Z'

export interface ModelLoad {
  /** Resolves once the page's events stream is open: the daemon tells only the pages already listening. */
  listening: Promise<void>
  /** The engine becomes ready: once the load has started, the model runs and the page is told so. */
  finish(): Promise<void>
}

/** Mocks a load of `model` that succeeds, in the daemon's own order:
 *   1. POST /engine/start answers 202 before the engine starts (services/engine-lifecycle.ts).
 *   2. The engine turns `starting`, and the list already says `loaded: true`: `loadedModelKeys()`
 *      (gateway/model-router.ts) counts a starting model as loaded.
 *   3. The engine turns `running` at `finish()`; `loaded` stays true.
 *  After each change GET /api/v1/events names the status and the list in one frame (`announceEngineChange`,
 *  engines/manager.ts). The daemon gathers changes for 150 ms first; here the frame goes out at once.
 *  The stream comes from a small local server, since `route.fulfill` cannot hold one open (as in
 *  chat-mocks.ts). Call before `page.goto(...)`. */
export async function mockModelLoad(page: Page, model: ModelEntry): Promise<ModelLoad> {
  let state: EngineState = 'stopped'
  const streams = new Set<ServerResponse>()
  let markStarted = () => {}
  const started = new Promise<void>((resolve) => { markStarted = resolve })

  const events = createServer((_req, res) => {
    streams.add(res)
    res.once('close', () => streams.delete(res))
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
    res.write(': connected\n\n')
  })
  await new Promise<void>((resolve) => events.listen(0, '127.0.0.1', resolve))
  const eventsUrl = `http://127.0.0.1:${(events.address() as AddressInfo).port}/`
  page.once('close', () => { events.closeAllConnections(); events.close() })
  // Taken from the page's side: React's StrictMode opens the stream twice in dev and drops the first, which can
  // still reach the server. The dropped one never gets a response in the page.
  const listening = new Promise<void>((resolve) => {
    page.on('response', (response) => { if (response.url() === eventsUrl) resolve() })
  })

  const changeState = (next: EngineState) => {
    state = next
    for (const stream of streams) stream.write('event: invalidate\ndata: ["status","models"]\n\n')
  }

  await page.route('**/api/v1/events', (route) => route.continue({ url: eventsUrl }))
  await page.route('**/api/v1/status', (route) => route.fulfill({ json: engineStatus(state, model) }))
  await page.route('**/api/v1/models', (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const list: ModelsList = {
      models: [{ ...model, loaded: state === 'starting' || state === 'running' }],
      scanning: false,
      lastScanAt: state === 'running' ? RUNNING_SCAN_AT : '2026-07-24T10:00:00.000Z',
    }
    return route.fulfill({ json: list })
  })
  await page.route('**/api/v1/engine/start', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    await route.fulfill({ status: 202, json: { ok: true } })
    changeState('starting')
    markStarted()
  })

  return {
    listening,
    async finish() {
      await started
      changeState('running')
    },
  }
}

/** GET /api/v1/status for an engine in `state`: it names the model while loading or running it. */
function engineStatus(state: EngineState, model: ModelEntry): Status {
  return {
    version: '0.0.0-test',
    engine: { id: 'llama-e2e', name: 'llama.cpp', state },
    model: state === 'starting' || state === 'running'
      ? { key: model.key, name: model.name, quant: model.quant, ctx: 8192, vision: false }
      : null,
    bench: { running: false },
    downloads: { active: 0 },
    telemetryLevel: 'off',
    uptimeSec: 60,
  }
}
