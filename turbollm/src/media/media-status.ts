// The media generation status (MGEN-C-080, MGEN-C-112): availability, queue phase and length, the running job, the
// GPU hold reason, the storage summary and, on a forwarding device, the media host's machine and state. `read` asks
// the backend (or the media host) and is what the status route and the snapshot send; `known` is the same shape from
// what the module last heard, for `/api/v1/status`, which answers at once and is polled every few seconds. The `nsfw`
// block is media-generation/nsfw-blur's (MGNB-C-105).
import type { MediaGenerationStatus, MediaHoldReason, MediaNsfwStatus, MediaRunningJob, MediaStorageSummary } from '../contract/media-status'
import type { Forwarding } from './backend/forwarding/forwarding'
import type { MediaCredential } from './domain/access'
import { OWNER } from './http/credential'
import type { MediaEvent, MediaEventListener } from './events/media-event-hub'
import type { AvailabilityView, JobService } from './job-service'
import type { MediaStore } from './store/media-store'

export interface MediaStatusDeps {
  jobs: JobService
  store: MediaStore
  forwarding: Forwarding | null
  /** The backend selected in Settings > Media generation. */
  backend: () => string
}

/** Where the status's `nsfw` block comes from (media-generation/nsfw-blur's state board). */
export interface NsfwBlock {
  read(): Promise<MediaNsfwStatus>
  known(): MediaNsfwStatus
}

/** Before media-generation/nsfw-blur is wired (a test that wires media by hand): judging is off. */
const NSFW_OFF: NsfwBlock = {
  read: async () => NSFW_OFF.known(),
  known: () => ({ blur: false, classifier: { state: 'off', count: null, machine: null, forwarded: false } }),
}

export class MediaStatusBoard implements MediaEventListener {
  private availability: AvailabilityView | null = null
  private hostStorage: MediaStorageSummary | null = null
  private refreshing = false
  private nsfw: NsfwBlock = NSFW_OFF

  constructor(private readonly deps: MediaStatusDeps) {}

  /** media-generation/nsfw-blur hands its state board in once it is built, after the media module. */
  showNsfw(block: NsfwBlock): void {
    this.nsfw = block
  }

  event(event: MediaEvent): void {
    if (event.name === 'mgen.availability') this.availability = availabilityFrom(event.data)
  }

  preview(): void {
    // Previews change nothing the status shows.
  }

  /** The status as `viewer` may see it, read from the backend or the media host now. */
  async read(viewer: MediaCredential): Promise<MediaGenerationStatus> {
    this.availability = await this.deps.jobs.availability()
    if (this.deps.forwarding && this.availability.state === 'ready') this.hostStorage = await this.hostSummary(this.deps.forwarding)
    return this.compose(viewer, this.availability, await this.nsfw.read())
  }

  /** The owner's status (`/api/v1/status` is for the owner and full-access keys) from what was last heard; the first call also starts a read, so the next one knows more. */
  known(): MediaGenerationStatus {
    if (!this.availability) this.refresh()
    return this.compose(OWNER, this.availability ?? { state: 'starting', modes: [] }, this.nsfw.known())
  }

  private refresh(): void {
    if (this.refreshing) return
    this.refreshing = true
    this.read(OWNER)
      .catch((error: unknown) => console.warn(`[media] status read failed: ${String(error)}`))
      .finally(() => {
        this.refreshing = false
      })
  }

  private async hostSummary(forwarding: Forwarding): Promise<MediaStorageSummary | null> {
    const read = await forwarding.media.summary()
    return read.kind === 'ok' ? summaryFrom(read.value.body) : this.hostStorage
  }

  private compose(viewer: MediaCredential, availability: AvailabilityView, nsfw: MediaNsfwStatus): MediaGenerationStatus {
    const queue = this.deps.jobs.queueSnapshot(viewer)
    const queued = typeof queue.queued === 'number' ? queue.queued : 0
    return {
      availability: availability.state,
      modes: [...availability.modes],
      backend: this.deps.backend(),
      phase: typeof queue.phase === 'string' ? queue.phase : 'idle',
      hold_reason: (queue.hold_reason ?? null) as MediaHoldReason,
      queue_length: queued,
      queued,
      running: runningFrom(queue.running),
      model: typeof queue.model === 'string' ? queue.model : null,
      storage: this.deps.forwarding ? this.hostStorage : this.deps.store.summary(viewer),
      link: this.linkOf(availability),
      nsfw,
    }
  }

  private linkOf(availability: AvailabilityView): MediaGenerationStatus['link'] {
    const machine = availability.machine ?? this.deps.forwarding?.media.chosenMachine() ?? null
    if (!this.deps.forwarding || !machine) return null
    return { machine, state: availability.state === 'forward_unreachable' ? 'unreachable' : 'reachable' }
  }
}

function availabilityFrom(data: Record<string, unknown>): AvailabilityView {
  const modes = Array.isArray(data.modes) ? data.modes.filter((mode): mode is string => typeof mode === 'string') : []
  return { state: String(data.state ?? 'starting'), modes, ...(typeof data.machine === 'string' ? { machine: data.machine } : {}) }
}

function runningFrom(value: unknown): MediaRunningJob | null {
  if (!value || typeof value !== 'object') return null
  const job = value as Record<string, unknown>
  const numberOrNull = (field: unknown) => (typeof field === 'number' ? field : null)
  return { id: String(job.id), stage: String(job.stage), step: numberOrNull(job.step), total: numberOrNull(job.total), percent: numberOrNull(job.percent) }
}

function summaryFrom(body: unknown): MediaStorageSummary | null {
  if (!body || typeof body !== 'object') return null
  const summary = body as Partial<MediaStorageSummary>
  return summary.total && summary.image && summary.video ? (summary as MediaStorageSummary) : null
}
