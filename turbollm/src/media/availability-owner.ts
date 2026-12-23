// The one owner of media generation's availability (CHEF-C-080 to CHEF-C-082, CHEF-C-108): every probe and note
// (the watch, a status or availability read, a submission, a backend start, a forwarding device's host link) reports
// its observation here; reads answer what it holds; it alone publishes `mgen.availability`, once per state change
// (state only, CHEF-PLAN-SF-8). An answer whose probe started before the last recorded observation is ignored, so a
// slow probe cannot overwrite a newer one (CHEF-C-082).
import type { MediaEventSink } from './events/media-event-hub'
import type { AvailabilityView } from './job-service'

export class AvailabilityOwner {
  private held: AvailabilityView | null = null
  /** When the probe of the held observation started, as a probe ticket; -Infinity until one is recorded. */
  private heldStart = Number.NEGATIVE_INFINITY
  private nextTicket = 1

  constructor(private readonly events: Pick<MediaEventSink, 'publish'>) {}

  /** A ticket marking a probe's start, increasing with each call; hand it back to `observe` with the probe's answer. */
  probeStarted(): number {
    return this.nextTicket++
  }

  /** Records `view` unless its probe started before the held one's (`startedAt`, a ticket); with no start it is
   *  recorded. Publishes when the recorded state differs from the held one. */
  observe(view: AvailabilityView, startedAt?: number): void {
    if (startedAt !== undefined && startedAt < this.heldStart) return
    if (startedAt !== undefined) this.heldStart = startedAt
    const changed = view.state !== this.held?.state
    this.held = { ...view }
    if (changed) this.events.publish({ name: 'mgen.availability', credential: null, data: { ...this.held } })
  }

  /** The held observation, or null before the first. */
  current(): AvailabilityView | null {
    return this.held
  }
}
