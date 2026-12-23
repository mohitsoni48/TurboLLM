// The forwarding backend as a forwarding device wires it (MGEN-C-005-008, MGEN-C-107): the chosen link, the job and
// media services the routes use in place of the local queue and store, and the connection to the media host's event
// stream. Host events, the reconnect steps and job adoptions run one at a time, in order. It never shares the GPU.
import type { SqlDb } from '../../../chat/store/sqlite-adapter.js'
import type { Config, DeepReadonly } from '../../../config/config'
import type { MediaClock } from '../../clock'
import type { AvailabilityOwner } from '../../availability-owner'
import type { MediaEventSink } from '../../events/media-event-hub'
import type { QueueStatus } from '../../queue/queue-status'
import type { MediaItem } from '../../store/media-repository'
import type { MediaStore } from '../../store/media-store'
import { ForwardedCapabilities } from './forwarded-capabilities'
import { ForwardedJobs } from './forwarded-jobs'
import { ForwardedMedia } from './forwarded-media'
import { ForwardedRepository } from './forwarded-repository'
import { ForwardLink } from './forward-link'
import { HostConnection } from './host-connection'
import type { ChosenLink } from './forward-link'
import type { HostEvent } from './server-sent-events'

/** Another part of the forwarding device following its media host (media-generation/nsfw-blur's verdicts and state):
 *  each call is taken in order after the jobs' own handling of the same event, reconnect or drop. */
export interface HostObserver {
  hostEvent(event: HostEvent): Promise<void> | void
  opened(link: ChosenLink): Promise<void> | void
  dropped(link: ChosenLink): void
}

export interface ForwardingOptions {
  db: SqlDb
  config: () => DeepReadonly<Config>
  clock: MediaClock
  store: MediaStore
  events: MediaEventSink
  /** The one availability owner, which the forwarded jobs report the host's availability to (CHEF-C-108). */
  availability: AvailabilityOwner
  status: QueueStatus
  fetchImpl?: typeof fetch
}

export class Forwarding {
  readonly jobs: ForwardedJobs
  readonly media: ForwardedMedia
  /** The media host's workflow capabilities and its `mgwf.*` events (media-generation/workflows MGWF-C-060.3). */
  readonly capabilities: ForwardedCapabilities
  /** The link chosen for media generation, and the host's own answers through it. */
  readonly link: ForwardLink
  private readonly connection: HostConnection
  private readonly observers: HostObserver[] = []
  private tail: Promise<unknown> = Promise.resolve()
  /** Set at daemon stop: work still queued then is dropped, as the database closes. */
  private stopped = false

  constructor(options: ForwardingOptions) {
    const link = new ForwardLink(options.config, options.clock, options.fetchImpl)
    this.link = link
    const repo = new ForwardedRepository(options.db)
    this.media = new ForwardedMedia({ store: options.store, repo, link, clock: options.clock })
    this.capabilities = new ForwardedCapabilities(link, options.events)
    this.connection = new HostConnection(link, options.clock, {
      event: (event) => {
        this.capabilities.hostEvent(event)
        this.takeInOrder('a host event', () => this.jobs.hostEvent(event))
        for (const observer of this.observers) this.takeInOrder('a host event', () => observer.hostEvent(event))
      },
      opened: (opened) => {
        this.takeInOrder('the reconnect', async () => {
          await this.jobs.linkRestored(opened)
          await this.media.flushDeletes()
        })
        for (const observer of this.observers) this.takeInOrder('the reconnect', () => observer.opened(opened))
      },
      dropped: (dropped) => {
        this.takeInOrder('the link drop', () => this.jobs.linkDropped(dropped.id, dropped.machine))
        for (const observer of this.observers) this.takeInOrder('the link drop', () => observer.dropped(dropped))
      },
    })
    this.jobs = new ForwardedJobs({
      link,
      repo,
      media: this.media,
      references: options.store.repo,
      events: options.events,
      availability: options.availability,
      status: options.status,
      clock: options.clock,
      inOrder: (work) => this.inOrder(work),
      whenListening: () => this.connection.whenListening(),
    })
  }

  start(): void {
    this.connection.start()
  }

  /** `observer` follows the host from now on; a link already open is reported to it as opened. */
  follow(observer: HostObserver): void {
    this.observers.push(observer)
    const link = this.link.chosen()
    if (link && this.connection.isListening(link.id)) this.takeInOrder('the reconnect', () => observer.opened(link))
  }

  stop(): void {
    this.stopped = true
    this.connection.stop()
    this.media.stop()
  }

  /** After a chat write on this device: deletes of host items no message references go to the host, and chat jobs
   *  no message references are cancelled there (MGEN-C-053). */
  afterChatWrite(deleted: readonly MediaItem[]): void {
    this.media.followDeleted(deleted)
    this.takeInOrder('cancelling unreferenced jobs', () => this.jobs.cancelUnreferenced())
  }

  private inOrder<T>(work: () => Promise<T> | T): Promise<T> {
    const result = this.tail.then(() => (this.stopped ? Promise.reject(new Error('media generation has stopped')) : work()))
    this.tail = result.catch(() => undefined)
    return result
  }

  private takeInOrder(what: string, work: () => Promise<void> | void): void {
    this.inOrder(work).catch((error: unknown) => {
      if (!this.stopped) console.warn(`[media] ${what} failed: ${String(error)}`)
    })
  }
}
