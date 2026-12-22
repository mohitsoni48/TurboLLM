import type { Page } from '@playwright/test'
import type { ModelEntry, ModelsList } from '@contract/models'

// Network mocks for the Models screen's Library tab. Like code-mocks.ts, only the endpoints the
// specs assert on are fulfilled here; every other call the app makes (status, settings, engines…)
// goes through to the daemon the e2e job runs on :6996. Typed from the daemon's own contract
// (src/contract/models.ts), so a change to the response shape shows up as a type error in this file.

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
