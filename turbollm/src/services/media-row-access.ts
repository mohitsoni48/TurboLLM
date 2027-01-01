// A media mode's default model file on the Downloads routes (media-generation/workflows SF-31, MGWF-C-070.1,
// MGWF-C-070.4): pausing, resuming, cancelling or deleting one is a configuration change, so a scoped credential (a
// remote-access token or a Turbo Link token) needs `config:write` for it, as for the Workflows section's own set
// actions. A chat model row stays under `downloads:write`; the owner's own key and the local browser are unscoped.
import type { ApiKey, DeepReadonly } from '../config/config'
import type { DownloadManager } from '../downloads/downloads'
import { hasCapability } from '../link/capabilities'

export const MEDIA_MODEL_GROUP = 'media-models:'

/** The refusal body when `key` may not act on the row `id`, or null when it may (or there is no such row). */
export function mediaRowRefusal(downloads: Pick<DownloadManager, 'list'>, id: string, key: DeepReadonly<ApiKey> | undefined): Record<string, unknown> | null {
  const row = downloads.list().find((r) => r.id === id)
  if (!row?.group?.startsWith(MEDIA_MODEL_GROUP) || !key?.grant || hasCapability(key, 'config:write')) return null
  return { error: { code: 'forbidden', capability: 'config:write', message: 'A media model download needs configuration access.' } }
}
