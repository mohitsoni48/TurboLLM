// The `nsfw` block of the media generation status and its `mgnb.state` pushes (MGNB-C-002, MGNB-C-012, MGNB-C-105,
// MGNB-C-106): this daemon's own setting and the classifier's state. Every change (the setting, a lease, the count,
// availability, the link dropping or returning) is pushed once to every client, as an event about no one's record.
import type { MediaEventSink } from '../events/media-event-hub'
import type { ClassifierHolder } from './classifier/classifier-holder'
import { hostClassifierState, type NsfwStatus, sameStatus } from './domain/classifier-state'
import type { JudgingWants } from './judging-wants'
import type { VerdictRepository } from './verdict-repository'

/** What the status route, the snapshot and `/api/v1/status` read. */
export interface NsfwStatusSource {
  /** The status now, checking the classifier's install first when judging is wanted. */
  read(): Promise<NsfwStatus>
  /** The status from what is known, without waiting. */
  known(): NsfwStatus
}

/** Pushes a status to every client when it differs from the last one pushed. */
export class NsfwStatePusher {
  private last: NsfwStatus | null = null

  constructor(private readonly events: MediaEventSink) {}

  push(status: NsfwStatus): void {
    if (this.last && sameStatus(this.last, status)) return
    this.last = status
    this.events.publish({ name: 'mgnb.state', data: { blur: status.blur, classifier: { ...status.classifier } }, credential: null })
  }
}

/** A media host's state: judging is wanted, the classifier is available, and how many wanted items are pending. */
export class HostNsfwState implements NsfwStatusSource {
  private stopped = false

  constructor(
    private readonly deps: { blur: () => boolean; wants: JudgingWants; repo: VerdictRepository; classifier: ClassifierHolder; pusher: NsfwStatePusher },
  ) {}

  async read(): Promise<NsfwStatus> {
    if (this.deps.wants.isWanted()) await this.deps.classifier.isAvailable()
    return this.known()
  }

  known(): NsfwStatus {
    const wanted = this.deps.wants.isWanted()
    const pending = wanted ? this.deps.repo.pendingCount(this.deps.wants.items()) : 0
    return { blur: this.deps.blur(), classifier: hostClassifierState({ wanted, available: this.deps.classifier.knownAvailable(), pending }) }
  }

  /** Something the state shows may have changed: pushed when it did, and again once the install check answers. */
  refresh(): void {
    if (this.stopped) return
    this.deps.pusher.push(this.known())
    if (!this.deps.wants.isWanted()) return
    this.deps.classifier
      .isAvailable()
      .then(() => {
        if (!this.stopped) this.deps.pusher.push(this.known())
      })
      .catch((error: unknown) => console.warn(`[media] nsfw classifier state could not be read: ${String(error)}`))
  }

  /** The daemon stops: the database closes, so nothing is read or pushed any more. */
  stop(): void {
    this.stopped = true
  }
}
