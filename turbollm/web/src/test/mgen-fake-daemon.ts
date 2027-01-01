// A fake TurboLLM daemon for the media generation web UI tests, the bottom layer of the page's route table
// (fake-daemon-table.ts). It answers the
// routes the seam plan names (docs/dexter/media-generation-web-typescript-plan.md, section 5) from one in-memory
// generation scene, holds the one `/api/v1/events` stream open and feeds it the named `mgen.*` events, records
// every request the page makes (MGEN-W-003), and can drop and restore the page's connection (MGEN-W-002). Nothing
// here reaches a real host: every request is answered in memory, and anything unknown is a 404.
//
// Assumed wire shapes (the plan names the routes and events, not every field; the implementer binds to these):
// - `MediaGenerationStatus` below, at `GET /api/v1/status` `.mediaGeneration` and `GET /api/v1/media-generation/status`.
// - `mgen.snapshot` `{ status, availability, queue, jobs }`, sent first on every stream open.
// - `mgen.job` a job snapshot `{ id, state, stage, step, total, percent, jobs_ahead, media_ids, end? }`.
// - `mgen.queue` `{ phase, hold_reason, queued, running, model }`.
// - `mgen.availability` `{ state, modes, machine?, linkState? }`.
// - settings: `comfyui.startCommand`, `comfyui.workingFolder`, `mediaGeneration { backend, sharesGpu, linkId }`.
// - whether the page runs on this computer: the existing `GET /api/v1/settings/network` `isHost`, which the daemon
//   answers from the same isLocalRequest test that refuses a start command or working folder change from any other
//   client (api/settings-routes.ts hostOnlyRefusal, MGEN-C-003.8). A remote browser's change of either is refused
//   with 403 `host_only`, as the daemon refuses it.
// - media-generation/nsfw-blur (its seam plan, section 5): the status carries `nsfw { blur, classifier }`, a settings
//   write of `mediaGeneration.blurNsfw` changes it and sends `mgnb.state` on every open stream, as the daemon pushes a
//   setting change to every client (MGNB-C-106).
// - revision 48 (plan section 11.3 D to H): the status carries `offered`, the backends the daemon's platform offers;
//   `GET /api/v1/status` `.engine` may read `state: 'reload_pending'` with `pendingReload { modelKey, modelName }` and
//   `reloadFailure { modelKey, modelName, reason }` (sent only to a credential holding `models:load`); the event
//   `engine.reload_failed` `{ model, model_key, options, reason }` and `engine.reload_cleared` reach every stream of a
//   credential holding `models:load`, and only those; `POST /api/v1/engine/reload-again` answers 202.
import { fakeDaemonTable, PAGE_ORIGIN, type RecordedRequest, resetFakeDaemonTable } from './fake-daemon-table'
import { hostNsfw, NSFW_OFF, type NsfwStatusWire } from './mgnb-wire'

export type { RecordedRequest } from './fake-daemon-table'

export type Credential = 'owner' | 'remote_with_media' | 'remote_without_media' | 'remote_models_load'

/** What the credential read `GET /api/v1/auth/whoami` answers for each credential (chat-engine-fixes CHEF-C-109,
 *  CHEF-PLAN-SF-11, test support under CHEF-C-002.4): the owner's page every capability the daemon defines, a remote
 *  token its grant's list. The owner holds `config:write`, the remote credentials do not, as the settings read decides
 *  today. */
export const WHOAMI_CAPABILITIES: Readonly<Record<Credential, readonly string[]>> = {
  owner: ['models:use', 'models:wake', 'models:load', 'models:unload', 'downloads:read', 'downloads:write', 'config:read', 'config:write', 'media:generate'],
  remote_with_media: ['models:use', 'media:generate'],
  remote_without_media: ['models:use'],
  remote_models_load: ['models:use', 'models:load'],
}
export type QueuePhase = 'idle' | 'running' | 'reloading'
export type HoldReason = 'queue' | 'gate_node' | 'both' | null

export interface RunningJob {
  id: string
  /** A job state name: `freeing_gpu`, `rendering`, `saving`, ... */
  stage: string
  step: number | null
  total: number | null
  percent: number | null
}

export interface StorageCount {
  count: number
  bytes: number
}

export interface StorageSummary {
  total: StorageCount
  image: StorageCount
  video: StorageCount
}

export interface GenerationScene {
  availability: string
  /** The backends the daemon's platform offers (`status.offered`); one entry is a read-only line, more a choice. */
  offered: string[]
  modes: string[]
  backend: 'comfyui' | 'forward'
  phase: QueuePhase
  hold_reason: HoldReason
  running: RunningJob | null
  queued: number
  model: string | null
  storage: StorageSummary
  link: { machine: string; state: string } | null
  /** The NSFW blur setting and classifier state (`status.nsfw`); a change through `apply` sends `mgnb.state`. */
  nsfw: NsfwStatusWire
}


export const ALL_MODES = ['text_to_image', 'text_to_video', 'image_to_image', 'image_to_video']
export const COMFYUI_ADDRESS = 'http://192.168.1.50:8188'

const EMPTY_STORAGE: StorageSummary = { total: { count: 0, bytes: 0 }, image: { count: 0, bytes: 0 }, video: { count: 0, bytes: 0 } }

export const IDLE_SCENE: GenerationScene = {
  availability: 'ready',
  offered: ['comfyui'],
  modes: ALL_MODES,
  backend: 'comfyui',
  phase: 'idle',
  hold_reason: null,
  running: null,
  queued: 0,
  model: null,
  storage: EMPTY_STORAGE,
  link: null,
  nsfw: NSFW_OFF,
}

/** The four items of contract:mgen-storage-summary: images of 1, 2 and 3 MB and one 10 MB video. */
export const FOUR_ITEMS_16_MB: StorageSummary = {
  total: { count: 4, bytes: 16_000_000 },
  image: { count: 3, bytes: 6_000_000 },
  video: { count: 1, bytes: 10_000_000 },
}

export interface FakeDaemonOptions {
  credential?: Credential
  /** Where the page runs: on the computer running TurboLLM (default), or in a remote or LAN browser. */
  browser?: 'this_computer' | 'remote'
  scene?: Partial<GenerationScene>
  comfyui?: Record<string, unknown>
  /** Extra top-level settings fields. */
  settings?: Record<string, unknown>
  /** Fields of the status read's `engine` over the default (a running llama.cpp). */
  engine?: Record<string, unknown>
}

export interface FakeDaemon {
  readonly requests: RecordedRequest[]
  readonly scene: GenerationScene
  readonly settings: Record<string, unknown>
  /** Changes the scene and sends the events a daemon sends for that change on every open stream. */
  apply(change: Partial<GenerationScene>): void
  /** Sends one named event on every open stream. */
  emit(event: string, data: unknown): void
  /** Changes the status read's `engine` and sends the `status` invalidation, as the daemon does on a state change. */
  setEngine(engine: Record<string, unknown>): void
  /** Sends `engine.reload_failed` to the streams of credentials holding `models:load` (the daemon's own filter). */
  emitReloadFailure(failure: Record<string, unknown>): void
  /** Ends a job: its `mgen.job` end event, then the queue change. */
  finishJob(jobId: string, mediaIds: string[], change: Partial<GenerationScene>): void
  /** Cuts the page's connection: open streams fail and every request fails as a network error until restored. */
  dropConnection(): void
  restoreConnection(): void
  /** The daemon side ends every open stream normally (a clean end, not a network failure); new opens are answered. */
  endStreams(): void
  openStreams(): number
  uninstall(): void
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function refusal(status: number, code: string, extra: Record<string, unknown> = {}): Response {
  return json(status, { error: { code, category: code, message: code, reason: code, ...extra } })
}

function sseFrame(event: string, data: unknown): Uint8Array {
  return new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

function baseStatus(engine: Record<string, unknown>): Record<string, unknown> {
  return {
    version: '1.0.0-test',
    engine,
    model: null,
    bench: { running: false },
    downloads: { active: 0 },
    telemetryLevel: 'off',
    uptimeSec: 1,
  }
}

function baseSettings(comfyui: Record<string, unknown>, extra: Record<string, unknown>): Record<string, unknown> {
  return {
    idleTtlMinutes: 60,
    vramHeadroomMb: 1024,
    port: 6996,
    autoGenerateTitles: true,
    openBrowserOnStart: true,
    autoLoadOnStart: false,
    modelDefaults: { ctx: 8192, ngl: 99, imageMaxTokens: 0, maxTokens: 0 },
    telemetryLevel: 'off',
    lanBind: false,
    requireApiKey: true,
    comfyui: { enabled: true, url: COMFYUI_ADDRESS, reverseGate: false, gatePath: '', ...comfyui },
    gateway: { autoSwap: true, keepN: 1 },
    hfTokenSet: false,
    ghTokenSet: false,
    experimental: { memory: false },
    mediaGeneration: { backend: 'comfyui', sharesGpu: null, linkId: null, blurNsfw: false },
    ...extra,
  }
}

function mergeDeep(target: Record<string, unknown>, patch: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(patch)) {
    const current = target[key]
    if (value && typeof value === 'object' && !Array.isArray(value) && current && typeof current === 'object') {
      mergeDeep(current as Record<string, unknown>, value as Record<string, unknown>)
    } else {
      target[key] = value
    }
  }
}

/** Installs the fake daemon on the page's route table. `uninstall()` ends the table (setup.ts also does after each test). */
export function installFakeDaemon(options: FakeDaemonOptions = {}): FakeDaemon {
  const credential = options.credential ?? 'owner'
  const scene: GenerationScene = { ...IDLE_SCENE, ...options.scene }
  const settings = baseSettings(options.comfyui ?? {}, options.settings ?? {})
  ;(settings.mediaGeneration as Record<string, unknown>).blurNsfw = scene.nsfw.blur
  const table = fakeDaemonTable()
  const requests: RecordedRequest[] = table.requests
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>()
  const jobs = new Map<string, Record<string, unknown>>()
  let offline = false
  let engine: Record<string, unknown> = { id: 'llama', name: 'llama.cpp', state: 'running', ...options.engine }
  const loadsModels = WHOAMI_CAPABILITIES[credential].includes('models:load')

  const generationStatus = () => ({
    availability: scene.availability,
    modes: scene.availability === 'ready' ? scene.modes : [],
    offered: scene.offered,
    backend: scene.backend,
    phase: scene.phase,
    hold_reason: scene.hold_reason,
    queue_length: scene.queued,
    queued: scene.queued,
    running: scene.running,
    model: scene.model,
    storage: scene.storage,
    link: scene.link,
    nsfw: scene.nsfw,
  })
  const availability = () => ({
    state: scene.availability,
    modes: scene.availability === 'ready' ? scene.modes : [],
    ...(scene.link ? { machine: scene.link.machine, linkState: scene.link.state } : {}),
  })
  const queueSnapshot = () => ({
    phase: scene.phase,
    hold_reason: scene.hold_reason,
    queued: scene.queued,
    running: scene.running,
    model: scene.model,
    jobs: [...jobs.values()],
  })
  const jobSnapshot = (job: RunningJob) => ({
    id: job.id,
    state: job.stage,
    stage: job.stage,
    step: job.step,
    total: job.total,
    percent: job.percent,
    jobs_ahead: 0,
    preview: null,
    media_ids: [],
  })
  const fullStatus = () => ({
    ...baseStatus(engine),
    comfyui: {
      enabled: true,
      installed: true,
      held: scene.hold_reason !== null,
      blocked: scene.hold_reason !== null,
      suspendedModelKey: scene.model,
      lastSignalAgoMs: null,
      installedVersion: 4,
      currentVersion: 4,
    },
    mediaGeneration: generationStatus(),
  })

  const send = (event: string, data: unknown) => {
    for (const controller of streams) controller.enqueue(sseFrame(event, data))
  }

  const openEventStream = (signal: AbortSignal | null | undefined): Response => {
    let own: ReadableStreamDefaultController<Uint8Array> | null = null
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        own = controller
        streams.add(controller)
        controller.enqueue(
          sseFrame('mgen.snapshot', { status: generationStatus(), availability: availability(), queue: queueSnapshot(), jobs: [...jobs.values()] }),
        )
      },
      cancel() {
        if (own) streams.delete(own)
      },
    })
    signal?.addEventListener('abort', () => {
      if (!own || !streams.has(own)) return
      streams.delete(own)
      own.error(new DOMException('aborted', 'AbortError'))
    })
    return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
  }

  /** A write of `mediaGeneration.blurNsfw` changes the status and is pushed as `mgnb.state`, as the daemon does. */
  const followBlurSetting = (patch: Record<string, unknown>) => {
    const blur = (patch.mediaGeneration as Record<string, unknown> | undefined)?.blurNsfw
    if (typeof blur !== 'boolean' || blur === scene.nsfw.blur) return
    scene.nsfw = scene.nsfw.classifier.forwarded ? { ...scene.nsfw, blur } : hostNsfw(blur)
    send('mgnb.state', scene.nsfw)
  }

  const onThisComputer = (options.browser ?? 'this_computer') === 'this_computer'
  const networkInfo = () => ({ lanBind: !onThisComputer, lanUrl: 'http://192.168.1.20:6996', hasApiKey: true, requireApiKey: true, isHost: onThisComputer })
  const changesStartFields = (body: unknown) => {
    const comfyui = (body as { comfyui?: Record<string, unknown> } | null)?.comfyui
    return !!comfyui && ('startCommand' in comfyui || 'workingFolder' in comfyui)
  }

  const mediaAllowed = WHOAMI_CAPABILITIES[credential].includes('media:generate')
  const configAllowed = credential === 'owner'

  const route = (method: string, path: string, body: unknown, signal: AbortSignal | null | undefined): Response => {
    if (path === '/api/v1/auth/whoami') return json(200, { capabilities: WHOAMI_CAPABILITIES[credential] })
    if (path === '/api/v1/events') return mediaAllowed || configAllowed || loadsModels ? openEventStream(signal) : refusal(403, 'forbidden')
    if (path === '/api/v1/engine/reload-again' && method === 'POST') return loadsModels ? json(202, { ok: true }) : refusal(403, 'permission_denied', { capability: 'models:load' })
    if (path === '/api/v1/status') return configAllowed ? json(200, fullStatus()) : refusal(403, 'forbidden')
    if (path === '/api/v1/settings/network') return configAllowed ? json(200, networkInfo()) : refusal(403, 'forbidden')
    if (path === '/api/v1/settings') {
      if (!configAllowed) return refusal(403, 'forbidden')
      if (method === 'PATCH' && !onThisComputer && changesStartFields(body)) return refusal(403, 'host_only', { field: 'comfyui.startCommand' })
      if (method === 'PATCH' && body && typeof body === 'object') {
        mergeDeep(settings, body as Record<string, unknown>)
        followBlurSetting(body as Record<string, unknown>)
      }
      return json(200, settings)
    }
    if (path.startsWith('/api/v1/media-generation/') || path.startsWith('/api/v1/media')) {
      if (!mediaAllowed) return refusal(403, 'permission_denied', { capability: 'media:generate' })
      if (path === '/api/v1/media-generation/status') return json(200, generationStatus())
      if (path === '/api/v1/media-generation/availability') return json(200, availability())
      if (path === '/api/v1/media-generation/queue') return json(200, queueSnapshot())
      if (path === '/api/v1/media/summary') return json(200, scene.storage)
      const job = /^\/api\/v1\/media-generation\/jobs\/([^/]+)$/.exec(path)
      if (job && jobs.has(decodeURIComponent(job[1]))) return json(200, jobs.get(decodeURIComponent(job[1])))
    }
    return refusal(404, 'not_found')
  }

  table.route('generation', (request) => {
    if (offline) throw new TypeError('Failed to fetch')
    if (request.url.origin !== PAGE_ORIGIN) throw new TypeError(`the fake daemon answers only the page's own origin, not ${request.url.origin}`)
    return route(request.method, request.path, request.body, request.init?.signal)
  })

  const apply = (change: Partial<GenerationScene>) => {
    const availabilityChanged = change.availability !== undefined && change.availability !== scene.availability
    Object.assign(scene, change)
    if (change.nsfw !== undefined) {
      ;(settings.mediaGeneration as Record<string, unknown>).blurNsfw = scene.nsfw.blur
      send('mgnb.state', scene.nsfw)
    }
    if (scene.running) jobs.set(scene.running.id, jobSnapshot(scene.running))
    if (availabilityChanged || change.link !== undefined || change.modes !== undefined) send('mgen.availability', availability())
    if (scene.running) send('mgen.job', jobs.get(scene.running.id))
    send('mgen.queue', { phase: scene.phase, hold_reason: scene.hold_reason, queued: scene.queued, running: scene.running, model: scene.model })
  }

  return {
    requests,
    scene,
    settings,
    apply,
    emit: send,
    setEngine(next) {
      engine = next
      send('invalidate', ['status'])
    },
    emitReloadFailure(failure) {
      if (loadsModels) send('engine.reload_failed', failure)
    },
    finishJob(jobId, mediaIds, change) {
      const ended = { ...(jobs.get(jobId) ?? { id: jobId }), state: 'done', stage: null, percent: 100, media_ids: mediaIds, end: { media_ids: mediaIds } }
      jobs.set(jobId, ended)
      if (!offline) send('mgen.job', ended)
      Object.assign(scene, change)
      if (!offline) apply({})
    },
    dropConnection() {
      offline = true
      for (const controller of streams) controller.error(new TypeError('network connection lost'))
      streams.clear()
    },
    restoreConnection() {
      offline = false
    },
    endStreams() {
      for (const controller of streams) controller.close()
      streams.clear()
    },
    openStreams: () => streams.size,
    uninstall() {
      for (const controller of streams) controller.close()
      streams.clear()
      resetFakeDaemonTable()
    },
  }
}
