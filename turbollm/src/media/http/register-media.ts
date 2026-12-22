// Mounts media generation on the daemon's app (MGEN-C-111): the job and media routes on `/api/v1` with the credential
// lanAuth admitted, and the same handlers on the Turbo Link façade `/api/link/v1` with the link token linkAuth
// resolved, plus the façade's own media event stream.
import type { Context, Hono } from 'hono'
import type { ApiKey, DeepReadonly } from '../../config/config'
import type { Deps } from '../../deps'
import type { SwapRecord } from '../queue/swap-record'
import type { MediaModule } from '../media-module'
import type { MediaStore } from '../store/media-store'
import type { MediaClock } from '../clock'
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
}

export function registerMedia(app: Hono, d: Deps, media: MediaWiring): void {
  const api: MediaMount = { prefix: '/api/v1', credentialOf: (c) => apiCredential(c, d), originOf: (_c, origin) => origin }
  const facade: MediaMount = {
    prefix: '/api/link/v1',
    credentialOf: (c) => linkCredential(linkKeyOf(c)),
    originOf: (c, origin) => linkOrigin(linkKeyOf(c), origin),
  }
  for (const mount of [api, facade]) {
    registerJobRoutes(app, media.module, mount)
    registerMediaRoutes(app, media.module, mount)
    registerCapabilitiesRoute(app, media.module, mount)
  }
  registerWorkflowWrites(app, media.module, api)
  registerModelRoutes(app, media.module, api)
  registerFacadeEvents(app, media.module, media.clock, facade)
}

/** The link token linkAuth put on the request (link/link-auth.ts). */
function linkKeyOf(c: Context): DeepReadonly<ApiKey> {
  return (c as unknown as Context<{ Variables: { linkKey: DeepReadonly<ApiKey> } }>).get('linkKey')
}
