// The media generation status (MGEN-C-080, MGEN-C-112): availability, queue phase and length, the running job, the
// GPU hold reason, the storage summary and, on a forwarding device, the media host's machine and state. `read` asks
// the backend (or the media host) and is what the status route and the snapshot send; `known` is the same shape from
// what the module last heard, for `/api/v1/status`, which answers at once and is polled every few seconds. The `nsfw`
// block is media-generation/nsfw-blur's (MGNB-C-105).
import type { MediaGenerationStatus, MediaHoldReason, MediaNsfwStatus, MediaRunningJob, MediaStorageSummary } from '../contract/media-status'
import type { AvailabilityOwner } from './availability-owner'
import type { Forwarding } from './backend/forwarding/forwarding'
import type { MediaCredential } from './domain/access'
import { OWNER } from './http/credential'
import type { AvailabilityView, JobService } from './job-service'
import type { MediaStore } from './store/media-store'

export interface MediaStatusDeps {
  jobs: JobService
  /** The availability owner the status composes from; `jobs.availability()` reports to it (CHEF-C-108). */
  availability: AvailabilityOwner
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

export class MediaStatusBoard {
  private hostStorage: MediaStorageSummary | null = null
  private refreshing = false
  private nsfw: NsfwBlock = NSFW_OFF

  constructor(private readonly deps: MediaStatusDeps) {}

  /** media-generation/nsfw-blur hands its state board in once it is built, after the media module. */
  showNsfw(block: NsfwBlock): void {
    this.nsfw = block
  }

  /** The status as `viewer` may see it, read from the backend or the media host now. */
  async read(viewer: MediaCredential): Promise<MediaGenerationStatus> {
    const probed = await this.deps.jobs.availability()
    const availability = this.deps.availability.current() ?? probed
    if (this.deps.forwarding && availability.state === 'ready') this.hostStorage = await this.hostSummary(this.deps.forwarding)
    return this.compose(viewer, availability, await this.nsfw.read())
  }

  /** The owner's status (`/api/v1/status` is for the owner and full-access keys) from what was last heard; the first call also starts a read, so the next one knows more. */
  known(): MediaGenerationStatus {
    const availability = this.deps.availability.current()
    if (!availability) this.refresh()
    return this.compose(OWNER, availability ?? { state: 'starting', modes: [] }, this.nsfw.known())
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
      // Forwarding is the Android app's only backend; a desktop daemon offers ComfyUI (MGEN-W-001.2).
      offered: this.deps.forwarding ? ['forward'] : ['comfyui'],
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

function runningFrom(value: unknown): MediaRunningJob | null {
  if (!value || typeof value !== 'object') return null
  const job = value as Record<string, unknown>
  const numberOrNull = (field: unknown) => (typeof field === 'number' ? field : null)
  const model = typeof job.model === 'string' ? job.model : null
  return { id: String(job.id), stage: String(job.stage), model, step: numberOrNull(job.step), total: numberOrNull(job.total), percent: numberOrNull(job.percent) }
}

function summaryFrom(body: unknown): MediaStorageSummary | null {
  if (!body || typeof body !== 'object') return null
  const summary = body as Partial<MediaStorageSummary>
  return summary.total && summary.image && summary.video ? (summary as MediaStorageSummary) : null
}
