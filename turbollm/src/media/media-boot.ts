// Media generation at daemon boot (MGEN-C-044, MGEN-C-050.4, MGEN-C-070.6): the module over the daemon's database and
// data folder, boot recovery, the reference index hooked to chat writes, and the one-time grant migration.
import type { ConversationStore } from '../chat/db'
import type { ConfigStore } from '../config/config'
import { FULL_PRESET_BEFORE_MEDIA } from '../link/capabilities'
import type { LinkCapability } from '../link/types'
import type { MediaBackend } from './backend/contract'
import { type MediaClock, systemClock } from './clock'
import { migrateGrants } from './domain/grant-migration'
import type { MediaWiring } from './http/register-media'
import { MediaModule, NO_GPU_HOLD } from './media-module'
import { MediaReferences } from './media-references'
import type { QueueGpuHold } from './queue/generation-queue'

/** What a boot (or a test) hands media generation. */
export interface MediaBootOptions {
  /** Backends besides ComfyUI, by the name Settings > Media generation stores. */
  backends?: Record<string, unknown>
  clock?: MediaClock
  platform?: 'desktop' | 'android'
}

export async function bootMedia(opts: { db: ConversationStore; store: ConfigStore; gpu?: QueueGpuHold; media?: MediaBootOptions }): Promise<MediaWiring> {
  const clock = opts.media?.clock ?? systemClock
  migrateGrantsOnce(opts.store)
  const module = new MediaModule({
    db: opts.db,
    dataDir: opts.store.dir(),
    config: () => opts.store.read(),
    clock,
    backends: (opts.media?.backends ?? {}) as Record<string, MediaBackend>,
    gpu: opts.gpu ?? NO_GPU_HOLD,
  })
  await module.recover()
  opts.db.referenceObserver = new MediaReferences(module.store, module.queue)
  return { module, store: module.store, clock }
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
