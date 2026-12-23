// Media generation at daemon boot (MGEN-C-044, MGEN-C-050.4, MGEN-C-070.6): the module over the daemon's database and
// data folder, boot recovery, the reference index hooked to chat writes, and the one-time grant migration.
import type { ConversationStore } from '../chat/db'
import type { ConfigStore } from '../config/config'
import type { ComfyGuard } from '../engines/comfy-guard'
import type { Manager } from '../engines/manager'
import { FULL_PRESET_BEFORE_MEDIA } from '../link/capabilities'
import type { LinkCapability } from '../link/types'
import type { MediaBackend } from './backend/contract'
import type { ComfyDeadlines } from './backend/comfyui/comfyui-client'
import { type MediaClock, systemClock } from './clock'
import { migrateGrants } from './domain/grant-migration'
import type { MediaWiring } from './http/register-media'
import { MediaModule, NO_GPU_HOLD } from './media-module'
import { MediaReferences } from './media-references'
import { GuardGpuHold } from './gpu-hold'
import { SwapRecord } from './queue/swap-record'
import { type GivenWorkflow, legacyWorkflows } from './queue/workflows'
import type { Mode } from './domain/values'
import type { DownloadManager } from '../downloads/downloads'
import { type GalleryBootOptions, GalleryModule } from './gallery/gallery-module'
import { bootNsfw, type NsfwBootOptions } from './nsfw/nsfw-boot'
import { MediaApi } from './api/media-api'

/** What a boot (or a test) hands media generation. */
export interface MediaBootOptions {
  /** Backends besides ComfyUI, by the name Settings > Media generation stores. */
  backends?: Record<string, unknown>
  clock?: MediaClock
  platform?: 'desktop' | 'android'
  /** Test builds only: workflows used in place of their mode's default (a flow's precondition, MGEN-C-013.4). */
  workflows?: readonly GivenWorkflow[]
  /** Test builds only: the workflow manifest file read in place of the bundled one (MGWF-C-102, the manifest seam). */
  workflowManifest?: string
  /** Test builds only: shortened ComfyUI call deadlines (CHEF-C-062); production keeps 30 s per call, 120 s per upload. */
  comfyDeadlines?: ComfyDeadlines
  /** Draws a job's seed when it asks for none (injected so tests can repeat one). */
  random?: () => number
  /** media-generation/gallery's boot seam: the transfer address clock and, in tests, a thumbnail maker. */
  gallery?: GalleryBootOptions
  /** media-generation/nsfw-blur's boot seam: the classifier install directory and, in tests, a runtime. */
  nsfw?: NsfwBootOptions
}

/** The GPU the queue shares with the chat model: the guard both hold it through, and the engine it swaps out. */
export interface MediaGpu {
  guard: ComfyGuard
  manager: Pick<Manager, 'status' | 'currentOpts' | 'onStateChange'>
}

export async function bootMedia(opts: {
  db: ConversationStore
  store: ConfigStore
  gpu?: MediaGpu
  media?: MediaBootOptions
  /** The daemon's download manager: a mode's default models download through it (MGWF-C-020). */
  downloads?: DownloadManager
}): Promise<MediaWiring> {
  const clock = opts.media?.clock ?? systemClock
  migrateGrantsOnce(opts.store)
  const swapRecord = new SwapRecord(opts.store.dir())
  const hold = opts.gpu ? new GuardGpuHold({ ...opts.gpu, swapRecord }) : null
  const module = new MediaModule({
    db: opts.db,
    dataDir: opts.store.dir(),
    config: () => opts.store.read(),
    clock,
    backends: (opts.media?.backends ?? {}) as Record<string, MediaBackend>,
    gpu: hold ?? NO_GPU_HOLD,
    platform: opts.media?.platform ?? (process.platform === 'android' ? 'android' : 'desktop'),
    legacyWorkflows: legacyWorkflows(opts.media?.workflows),
    workflowManifest: opts.media?.workflowManifest,
    comfyDeadlines: opts.media?.comfyDeadlines,
    activeWorkflows: activeChoices(opts.store),
    random: opts.media?.random ?? Math.random,
    modelFiles: opts.downloads,
  })
  if (opts.downloads) opts.downloads.onRowsChanged = () => module.workflows?.downloads.rowsChanged()
  hold?.follow(module.status)
  await module.recover()
  opts.db.referenceObserver = new MediaReferences(module.store, module.orphanFollower())
  const gallery = new GalleryModule({
    db: opts.db,
    store: module.store,
    forwarded: module.forwarding?.media ?? null,
    dataDir: opts.store.dir(),
    clock,
    linkName: (linkId) => opts.store.read().apiKeys.find((key) => key.id === linkId)?.name ?? null,
    boot: opts.media?.gallery,
  })
  gallery.recover()
  const nsfw = bootNsfw({ module, db: opts.db, store: opts.store, clock, nsfw: opts.media?.nsfw })
  const api = new MediaApi(module, opts.db.handle, clock)
  await api.videos.completeInterruptedDeletes()
  return { module, store: module.store, clock, swapRecord, gallery, nsfw, api }
}

/** The active workflow per mode in config (MGWF-C-060.4): a mode without an entry runs its default. */
function activeChoices(store: ConfigStore) {
  return {
    read: () => activeOf(store.read().mediaGeneration),
    write: (mode: Mode, workflowId: string | null) =>
      store.update((c) => {
        const next = { ...activeOf(c.mediaGeneration) }
        if (workflowId === null) delete next[mode]
        else next[mode] = workflowId
        c.mediaGeneration.activeWorkflows = next
      }),
  }
}

/** The choices in a config section; one held in memory without the field (a test build's hand-made section) has
 *  none, so every mode runs its default. */
function activeOf(section: { activeWorkflows?: Readonly<Record<string, string>> }): Readonly<Record<string, string>> {
  return section.activeWorkflows ?? {}
}

/** Link tokens minted with the full preset before media generation gain `media:generate`, once (MGEN-C-070.6). */
function migrateGrantsOnce(store: ConfigStore): void {
  if (store.read().mediaGeneration.grantsMigrated) return
  store.update((c) => {
    const keys = c.apiKeys.map((key) => ({ ...key, grant: key.grant ?? null }))
    c.apiKeys = migrateGrants(keys, FULL_PRESET_BEFORE_MEDIA).map(({ grant, ...key }) => ({
      ...key,
      ...(grant ? { grant: { ...grant, capabilities: grant.capabilities as LinkCapability[] } } : {}),
    }))
    c.mediaGeneration.grantsMigrated = true
  })
}
