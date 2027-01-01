// Media events on an event stream (MGEN-C-040-042, MGEN-C-057, MGEN-C-105): the daemon's `/api/v1/events` channel
// carries them beside its invalidations for a credential holding `media:generate`, and the Turbo Link façade has a
// stream of its own for a link token.
import type { Hono } from 'hono'
import { serveEventChannel } from '../../events/events-routes'
import type { MediaCredential } from '../domain/access'
import { MEDIA_CAPABILITY } from '../domain/access'
import { MediaRelay, type MediaSink } from '../events/media-relay'
import type { MediaModule } from '../media-module'
import type { MediaClock } from '../clock'
import { denied, type MediaMount } from './route-access'

export interface MediaFeed {
  /** Writes the snapshot; resolves once it is out. */
  start(): Promise<void>
  /** Settles once the relay has closed (ERRS-C-014). */
  readonly ended: Promise<void>
  close(): void
}

/** Whether a credential hears media events at all. */
export function hearsMedia(credential: MediaCredential): boolean {
  return credential.grant === null || credential.grant.includes(MEDIA_CAPABILITY)
}

/** A relay of every media event `viewer` may see onto `sink`, the snapshot first. */
export function mediaFeed(media: MediaModule, clock: MediaClock, sink: MediaSink, viewer: MediaCredential): MediaFeed {
  const relay = new MediaRelay(sink, viewer, clock, (who) => media.snapshot(who), () => media.workflowSnapshot(), undefined, (id) => media.store.repo.isInChat(id))
  const unsubscribe = media.events.subscribe(relay)
  const leaveWatch = media.availabilityWatch.join()
  return {
    start: () => relay.start(),
    ended: relay.ended,
    close: () => {
      leaveWatch()
      unsubscribe()
      relay.close()
    },
  }
}

/** The façade's media event stream (`/api/link/v1/media-generation/events`): the event channel's connection, with
 *  the media feed alone. */
export function registerFacadeEvents(app: Hono, media: MediaModule, clock: MediaClock, mount: MediaMount): void {
  app.get(`${mount.prefix}/media-generation/events`, (c) => {
    const credential = mount.credentialOf(c)
    const refusal = denied(c, credential, 'subscribe')
    if (refusal) return refusal
    return serveEventChannel(c, { feed: (_c, sink) => mediaFeed(media, clock, sink, credential), hearsInvalidations: () => false })
  })
}
