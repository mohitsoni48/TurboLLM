// Mounts media generation on the daemon's app (MGEN-C-111): the job and media routes on `/api/v1` with the credential
// lanAuth admitted, and the same handlers on the Turbo Link façade `/api/link/v1` with the link token linkAuth
// resolved, plus the façade's own media event stream.
import type { Context, Hono } from 'hono'
import type { ApiKey, DeepReadonly } from '../../config/config'
import type { Deps } from '../../deps'
import { isLocalOrAuthenticated, resolveKey } from '../../auth'
import type { SwapRecord } from '../queue/swap-record'
import type { MediaModule } from '../media-module'
import type { MediaStore } from '../store/media-store'
import type { MediaClock } from '../clock'
import type { GalleryModule } from '../gallery/gallery-module'
import type { MediaApi } from '../api/media-api'
import { registerGallery } from '../gallery/register-gallery'
import type { NsfwModule } from '../nsfw/nsfw-module'
import { registerJudgeRoute } from '../nsfw/http/judge-routes'
import { apiCredential, linkCredential, linkOrigin } from './credential'
import { registerFacadeEvents } from './media-events'
import { registerJobRoutes } from './job-routes'
import { registerMediaRoutes } from './media-routes'
import type { MediaMount } from './route-access'
import { registerCapabilitiesRoute, registerModelRoutes, registerWorkflowWrites } from './workflow-routes'

export interface MediaWiring {
  module: MediaModule
  /** The media store; the orphan sweep step of the attachment janitor (chat/attachment-janitor.ts). */
  store: MediaStore
  clock: MediaClock
  /** The chat model a swap took out, kept across a stop mid-swap (MGEN-C-060.3); absent where nothing swaps. */
  swapRecord?: SwapRecord
  /** media-generation/gallery: its listing, thumbnails, transfers, exports and imports; the orphan sweep's thumbnail
   *  step is `gallery.thumbnails`. Absent in tests that wire media by hand. */
  gallery?: GalleryModule
  /** media-generation/nsfw-blur: judging, verdicts and the classifier state. Absent in tests that wire media by hand. */
  nsfw?: NsfwModule
  /** media-generation/api: the /v1 image and video endpoints the gateway dispatches to. Absent in tests that wire
   *  media by hand. */
  api?: MediaApi
}

export function registerMedia(app: Hono, d: Deps, media: MediaWiring): void {
  const api: MediaMount = { prefix: '/api/v1', credentialOf: (c) => apiCredential(c, d), originOf: (_c, origin) => origin }
  const facade: MediaMount = {
    prefix: '/api/link/v1',
    credentialOf: (c) => linkCredential(linkKeyOf(c)),
    originOf: (c, origin) => linkOrigin(linkKeyOf(c), origin),
  }
  const gallery = media.gallery
  const onDeleted = gallery ? (item: { id: string; origin: Record<string, unknown> }) => gallery.log.deleted(item.id, String(item.origin.kind), 'deleted') : undefined
  for (const mount of [api, facade]) {
    registerJobRoutes(app, media.module, mount)
    registerMediaRoutes(app, media.module, mount, onDeleted)
    registerCapabilitiesRoute(app, media.module, mount)
  }
  if (gallery) registerGallery(app, d, media.module, gallery, { api, facade, linkKeyOf })
  // A scoped key passed lanAuth's capability check (config:write); it is not an ordinary key, so it is named here.
  const mayWrite = (c: Context) => isLocalOrAuthenticated(c, d) || resolveKey(c, d)?.grant !== undefined
  registerWorkflowWrites(app, media.module, api, mayWrite)
  registerModelRoutes(app, media.module, api, mayWrite)
  registerFacadeEvents(app, media.module, media.clock, facade)
  // A forwarding device's judge lease, on a media host's façade only (media-generation/nsfw-blur SF-5).
  if (media.nsfw?.wants) registerJudgeRoute(app, media.nsfw.wants, facade)
}

/** The link token linkAuth put on the request (link/link-auth.ts). */
function linkKeyOf(c: Context): DeepReadonly<ApiKey> {
  return (c as unknown as Context<{ Variables: { linkKey: DeepReadonly<ApiKey> } }>).get('linkKey')
}
