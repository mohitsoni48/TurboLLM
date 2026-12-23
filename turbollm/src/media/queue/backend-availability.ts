// The selected backend's availability as subscribers see it (MGEN-C-004.2): every read is sent on when it differs
// from the last one sent, and a state the daemon knows without asking the backend (a start under way) is sent too.
import type { BackendSwitch } from '../backend/backend-switch'
import type { MediaEventSink } from '../events/media-event-hub'
import type { AvailabilityView } from '../job-service'

export class BackendAvailability {
  private lastState: string | null = null

  constructor(
    private readonly backend: BackendSwitch,
    private readonly events: MediaEventSink,
  ) {}

  async read(): Promise<AvailabilityView> {
    const read = await this.backend.availability()
    const view: AvailabilityView = { state: read.state, modes: read.state === 'ready' ? [...this.backend.modes()] : [], ...(read.machine ? { machine: read.machine } : {}) }
    this.note(view)
    return view
  }

  /** Sends an availability state the daemon knows without asking the backend (a start under way). */
  note(view: AvailabilityView): void {
    if (view.state === this.lastState) return
    this.lastState = view.state
    this.events.publish({ name: 'mgen.availability', credential: null, data: { ...view } })
  }
}
