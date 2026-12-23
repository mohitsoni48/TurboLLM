// flow:tsup-one-route-table (TSUP-C-040.1 to TSUP-C-040.4): every fake daemon layer (generation, chat, gallery,
// cards, composer) and every per-test route or hold registers on one route table that replaces the page's `fetch` once
// and keeps one request log. Each test puts `fetch` behind a recording property first, so every replacement is
// counted, whether by assignment or by `vi.stubGlobal` (which redefines the property).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installCardRoutes } from './mgch-card-scene'
import { CHAT_MODEL } from './mgch-chat-daemon'
import { serveComposerRoutes, WORKFLOW_CAPABILITIES_PATH } from './mgch-composer-daemon'
import { fakeDaemonTable } from './fake-daemon-table'
import { type GalleryDaemon, installGalleryDaemon } from './mggl-gallery-daemon'

interface TableRequest {
  method: string
  path: string
}

const STATUS_READ = 'GET /api/v1/status'
const PER_TEST_SKILLS = [{ id: 'from-the-test', name: 'From the test' }]

/** One request to a route of each layer, keyed by the layer that alone answers it. */
const LAYER_READS = {
  generation: 'GET /api/v1/media-generation/queue',
  chat: 'GET /api/v1/folders',
  gallery: 'GET /api/v1/media/m-1',
  cards: 'GET /api/v1/media-generation/model-wait',
  composer: `GET ${WORKFLOW_CAPABILITIES_PATH}`,
} as const
const PER_TEST_READ = 'GET /api/v1/skills'

interface FetchReplacements {
  count(): number
  restore(): void
}

let replacements: FetchReplacements
let daemon: GalleryDaemon | undefined

beforeEach(() => {
  replacements = recordFetchReplacements()
})

afterEach(() => {
  daemon?.uninstall()
  daemon = undefined
  vi.unstubAllGlobals()
  replacements.restore()
})

describe('one route table', () => {
  it('TSUP-C-040.1 TSUP-C-040.2 TSUP-C-040.3 TSUP-C-040.4 layers installed first, then a per-test route and a status hold: fetch replaced once, the route and the hold take effect, each request logged once', async () => {
    daemon = installEveryLayer()
    const table = fakeDaemonTable()
    addPerTestRoute(table)
    const release = table.hold(isStatusRead)

    await expectOneTableAnswering(table, release)
  })

  it('TSUP-C-040.1 TSUP-C-040.2 TSUP-C-040.3 TSUP-C-040.4 a per-test route and a status hold added first, then the layers: fetch replaced once, the route and the hold take effect, each request logged once', async () => {
    const table = fakeDaemonTable()
    addPerTestRoute(table)
    const release = table.hold(isStatusRead)
    daemon = installEveryLayer()

    await expectOneTableAnswering(table, release)
  })
})

function installEveryLayer(): GalleryDaemon {
  const installed = installGalleryDaemon()
  installed.seed({ id: 'm-1' })
  installCardRoutes(installed)
  serveComposerRoutes(installed)
  return installed
}

function addPerTestRoute(table: ReturnType<typeof fakeDaemonTable>): void {
  table.route('test', async (request: TableRequest, next: () => Promise<Response | null>) =>
    `${request.method} ${request.path}` === PER_TEST_READ ? json(PER_TEST_SKILLS) : next(),
  )
}

function isStatusRead(request: TableRequest): boolean {
  return `${request.method} ${request.path}` === STATUS_READ
}

async function expectOneTableAnswering(table: ReturnType<typeof fakeDaemonTable>, release: () => void): Promise<void> {
  let statusSettled = false
  const status = read(STATUS_READ).then((answer) => {
    statusSettled = true
    return answer
  })

  const layerAnswers = []
  for (const request of Object.values(LAYER_READS)) layerAnswers.push(await read(request))
  const perTest = await read(PER_TEST_READ)

  expect(layerAnswers.map((answer) => answer.status)).toEqual([200, 200, 200, 200, 200])
  expect(await layerAnswers[2].json()).toMatchObject({ id: 'm-1' })
  expect(await layerAnswers[3].json()).toMatchObject({ held: false })
  expect(await perTest.json()).toEqual(PER_TEST_SKILLS)
  expect(statusSettled).toBe(false)

  release()
  const statusAnswer = await status
  expect(statusAnswer.status).toBe(200)
  expect(await statusAnswer.json()).toMatchObject({ model: CHAT_MODEL })

  expect(replacements.count()).toBe(1)
  const logged = table.requests.map((request: TableRequest) => `${request.method} ${request.path}`)
  expect(logged).toEqual([STATUS_READ, ...Object.values(LAYER_READS), PER_TEST_READ])
  for (const view of [daemon?.requests ?? [], daemon?.media.requests ?? []]) {
    for (const entry of view) expect(table.requests).toContain(entry)
    expect(new Set(view).size).toBe(view.length)
  }
}

function read(request: string): Promise<Response> {
  const [method, path] = request.split(' ')
  return fetch(path, { method })
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

/** Puts `fetch` behind a recording property: an assignment and a redefinition (`vi.stubGlobal`) of a new function
 *  each count as one replacement. A redefinition with an accessor (the stubs' restore) is passed through. */
function recordFetchReplacements(): FetchReplacements {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'fetch')
  const define = Object.defineProperty
  let current: typeof fetch = globalThis.fetch
  let count = 0
  const replace = (next: typeof fetch) => {
    count++
    current = next
  }
  define(globalThis, 'fetch', { configurable: true, enumerable: true, get: () => current, set: replace })
  const redefinitions = vi.spyOn(Object, 'defineProperty').mockImplementation(<T,>(target: T, key: PropertyKey, descriptor: PropertyDescriptor & ThisType<unknown>): T => {
    if (target === globalThis && key === 'fetch' && 'value' in descriptor) {
      replace(descriptor.value as typeof fetch)
      return target
    }
    return define(target, key, descriptor)
  })
  return {
    count: () => count,
    restore() {
      redefinitions.mockRestore()
      if (original) define(globalThis, 'fetch', original)
      else Reflect.deleteProperty(globalThis, 'fetch')
    },
  }
}
