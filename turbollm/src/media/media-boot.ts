// Media generation at daemon boot (MGEN-C-044, MGEN-C-050.4, MGEN-C-070.6): the module over the daemon's database and
// data folder, boot recovery, the reference index hooked to chat writes, and the one-time grant migration.
import type { ConversationStore } from '../chat/db'
import type { ConfigStore } from '../config/config'
import type { ComfyGuard } from '../engines/comfy-guard'
import type { Manager } from '../engines/manager'
import { FULL_PRESET_BEFORE_MEDIA } from '../link/capabilities'
import type { LinkCapability } from '../link/types'
import type { MediaBackend } from './backend/contract'
import { type MediaClock, systemClock } from './clock'
import { migrateGrants } from './domain/grant-migration'
import type { MediaWiring } from './http/register-media'
import { MediaModule, NO_GPU_HOLD } from './media-module'
import { MediaReferences } from './media-references'
import { GuardGpuHold } from './gpu-hold'
import { SwapRecord } from './queue/swap-record'
import { type GivenWorkflow, workflowCatalogue } from './queue/workflows'

/** What a boot (or a test) hands media generation. */
export interface MediaBootOptions {
  /** Backends besides ComfyUI, by the name Settings > Media generation stores. */
  backends?: Record<string, unknown>
  clock?: MediaClock
  platform?: 'desktop' | 'android'
  /** Test builds only: workflows used in place of their mode's default (a flow's precondition, MGEN-C-013.4). */
  workflows?: readonly GivenWorkflow[]
}

/** The GPU the queue shares with the chat model: the guard both hold it through, and the engine it swaps out. */
export interface MediaGpu {
  guard: ComfyGuard
  manager: Pick<Manager, 'status' | 'currentOpts' | 'onStateChange'>
}

export async function bootMedia(opts: { db: ConversationStore; store: ConfigStore; gpu?: MediaGpu; media?: MediaBootOptions }): Promise<MediaWiring> {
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
    workflowFor: workflowCatalogue(opts.media?.workflows),
  })
  hold?.follow(module.status)
  await module.recover()
  opts.db.referenceObserver = new MediaReferences(module.store, module.orphanFollower())
  return { module, store: module.store, clock, swapRecord }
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
