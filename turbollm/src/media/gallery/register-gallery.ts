// Mounts the gallery on the daemon's app (plan section 5): its reads on the daemon's API, thumbnails and transfer
// addresses on the API and the Turbo Link façade, the credential-free transfer route, and the export routes.
import type { Context, Hono } from 'hono'
import { resolveKey } from '../../auth'
import type { ApiKey, DeepReadonly } from '../../config/config'
import type { Deps } from '../../deps'
import { MEDIA_CAPABILITY } from '../domain/access'
import type { MediaModule } from '../media-module'
import type { MediaMount } from '../http/route-access'
import { runLogAnswer } from '../../api/run-log-answer'
import { registerExportRoutes, serveExport } from './export/export-routes'
import type { GalleryModule } from './gallery-module'
import { registerGalleryRoutes } from './listing/gallery-routes'
import { type GalleryMount, registerMediaTransferRoutes } from './transfer/media-transfer-routes'
import type { TransferTarget } from './transfer/transfer-tokens'

export function registerGallery(app: Hono, d: Deps, media: MediaModule, gallery: GalleryModule, mounts: { api: MediaMount; facade: MediaMount; linkKeyOf(c: Context): DeepReadonly<ApiKey> }): void {
  const api: GalleryMount = { ...mounts.api, keyIdOf: (c) => resolveKey(c, d)?.id ?? null }
  const facade: GalleryMount = { ...mounts.facade, keyIdOf: (c) => mounts.linkKeyOf(c).id }
  registerGalleryRoutes(app, { store: media.store, listing: gallery.listing, queries: gallery.queries }, api)
  registerMediaTransferRoutes(
    app,
    {
      store: media.store,
      forwarded: media.forwarding?.media ?? null,
      thumbnails: gallery.thumbnails,
      tokens: gallery.tokens,
      keyStillValid: (keyId, target) => keyStillValid(d, keyId, target),
      serveExport: (c, target) => serveExport(c, d, gallery.exports, target),
      serveRunLog: (c) => runLogAnswer(c, d.bench),
    },
    [api, facade],
  )
  registerExportRoutes(app, d, gallery.exports, gallery.tokens, api)
}

/** Whether the key a transfer token is bound to still exists and may still reach what it names: a revoked key, or one
 *  that lost `media:generate`, voids its addresses (security note in docs/stack-decision.md). */
function keyStillValid(d: Deps, keyId: string, target: TransferTarget): boolean {
  const key = d.store.read().apiKeys.find((each) => each.id === keyId)
  if (!key) return false
  if (target.kind === 'run_log') return true
  const needsMedia = target.kind === 'media' || target.includeMedia
  return !needsMedia || !key.grant || key.grant.capabilities.includes(MEDIA_CAPABILITY as never)
}
