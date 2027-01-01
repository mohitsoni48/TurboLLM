// Media events on the daemon's event channel `/api/v1/events` (MGEN-C-105, MGEN-C-070): a caller holding
// `media:generate` hears them, the snapshot first; a remote credential admitted for them alone hears no invalidations.
import type { Context } from 'hono'
import type { Deps } from '../../deps'
import type { EventsRouteOptions } from '../../events/events-routes'
import { apiCredential } from './credential'
import { hearsMedia, mediaFeed } from './media-events'

export function mediaChannel(d: Deps): EventsRouteOptions {
  const media = d.media
  if (!media) return {}
  return {
    feed: (c: Context, sink) => {
      const credential = apiCredential(c, d)
      return hearsMedia(credential) ? mediaFeed(media.module, media.clock, sink, credential) : null
    },
    hearsInvalidations: (c: Context) => {
      const credential = apiCredential(c, d)
      return credential.grant === null || credential.grant.includes('config:read')
    },
  }
}
