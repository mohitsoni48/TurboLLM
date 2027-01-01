// The selected backend's availability as the daemon probes it (MGEN-C-004.2, CHEF-C-108): every probe and every
// state the daemon knows without asking the backend (a start under way) is reported to the one availability owner,
// which alone publishes it. A read answers what the owner holds once the probe is reported, so a probe that answers
// after a newer one answers the newer state (CHEF-C-082).
import type { AvailabilityOwner } from '../availability-owner'
import type { BackendSwitch } from '../backend/backend-switch'
import type { AvailabilityView } from '../job-service'

export class BackendAvailability {
  constructor(
    private readonly backend: BackendSwitch,
    private readonly owner: AvailabilityOwner,
  ) {}

  async read(): Promise<AvailabilityView> {
    const started = this.owner.probeStarted()
    const read = await this.backend.availability()
    const view: AvailabilityView = { state: read.state, modes: read.state === 'ready' ? [...this.backend.modes()] : [], ...(read.machine ? { machine: read.machine } : {}) }
    this.owner.observe(view, started)
    return this.owner.current() ?? view
  }

  /** Reports an availability state the daemon knows without asking the backend (a start under way). */
  note(view: AvailabilityView): void {
    this.owner.observe(view, this.owner.probeStarted())
  }
}
