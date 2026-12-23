// The media generation module as the daemon wires it (MGEN-C-100-115): its schema and storage, the event hub, the
// selected backend, the queue and its runner, boot recovery and stop. Routes and the event channel reach it through
// `jobs` and `store`; the boot passes the platform's backends and, for tests, a clock.
import type { AvailabilityOwner } from './availability-owner'
import type { ComfyDeadlines } from './backend/comfyui/comfyui-client'
import type { MediaBackend } from './backend/contract'
import type { BackendSwitch } from './backend/backend-switch'
import type { MediaClock } from './clock'
import type { MediaEventHub } from './events/media-event-hub'
import { Forwarding } from './backend/forwarding/forwarding'
import type { JobService } from './job-service'
import { buildMediaParts } from './media-parts'
import { cancelUnreferencedJobs, type OrphanFollower } from './media-references'
import type { GenerationQueue, QueueGpuHold } from './queue/generation-queue'
import type { QueueStatus } from './queue/queue-status'
import { AcceptanceLock } from './queue/acceptance-lock'
import { JobIntake } from './queue/job-intake'
import type { JobRepository } from './queue/job-repository'
import { PASS_THROUGH_RESOLVER } from './workflows/workflow-resolver'
import { WorkflowsModule } from './workflows/workflows-module'
import type { ModelFileDownloads } from './workflows/model-downloads'
import { AvailabilityWatch } from './workflows/availability-watch'
import type { ActiveChoices } from './workflows/workflow-catalog'
import { type CapabilitiesSource, localCapabilities } from './workflows/capabilities-source'
import type { MediaFiles } from './store/media-files'
import type { MediaStore } from './store/media-store'
import type { ConversationStore } from '../chat/db'
import type { Config, DeepReadonly } from '../config/config'
import type { MediaCredential } from './domain/access'
import { MediaStatusBoard } from './media-status'

export interface MediaModuleOptions {
  db: ConversationStore
  dataDir: string
  config: () => DeepReadonly<Config>
  clock: MediaClock
  /** Backends this platform offers besides ComfyUI, by the name Settings > Media generation stores. */
  backends: Record<string, MediaBackend>
  /** The GPU hold the queue takes while it renders on a backend that shares the GPU. */
  gpu: QueueGpuHold
  /** A forwarding device (the Android daemon) hands every job and media item to its linked media host (MGEN-W-001). */
  platform: 'desktop' | 'android'
  /** Test builds only: the manifest file read in place of the bundled one (MGWF-C-102). */
  workflowManifest?: string
  /** Test builds only: shortened ComfyUI call deadlines (CHEF-C-062). */
  comfyDeadlines?: ComfyDeadlines
  /** The active workflow per mode, kept in config (MGWF-C-060). */
  activeWorkflows: ActiveChoices
  /** Draws a job's seed when it asks for none. */
  random: () => number
  /** The download manager's model-file side, for a mode's default models (MGWF-C-020). */
  modelFiles?: ModelFileDownloads
}

/** A GPU hold for a daemon without one (no chat engines to free): taken and given back at once. */
export const NO_GPU_HOLD: QueueGpuHold = { acquire: async () => undefined, release: () => undefined, renew: () => undefined, stop: () => undefined }

export class MediaModule {
  readonly events: MediaEventHub
  /** The one owner of availability: every probe reports to it, and it alone publishes it (CHEF-C-108). */
  readonly availability: AvailabilityOwner
  readonly store: MediaStore
  /** The jobs the routes and the event channel reach: the local queue, or the media host's through the link. */
  readonly jobs: JobService
  /** Present on a forwarding device: media there live on the media host. */
  readonly forwarding: Forwarding | null
  readonly queue: GenerationQueue
  readonly status: QueueStatus
  readonly backend: BackendSwitch
  /** The status the chip, panel and Settings block render (MGEN-C-112). */
  readonly statusBoard: MediaStatusBoard
  /** media-generation/workflows on a media host; null on a forwarding device, whose media host is read. */
  readonly workflows: WorkflowsModule | null
  /** Job acceptance: check, resolve against the workflow, submit, under the acceptance lock. */
  readonly intake: JobIntake
  readonly acceptanceLock = new AcceptanceLock()
  /** Where the workflow capabilities read comes from: the catalog here, or the media host's read (MGWF-C-060.3). */
  readonly capabilities: CapabilitiesSource
  /** Reads availability every 5 s while an event-channel subscriber is connected (SF-33, SB-8). */
  readonly availabilityWatch: AvailabilityWatch
  private readonly files: MediaFiles
  private readonly repo: JobRepository

  constructor(private readonly options: MediaModuleOptions) {
    const parts = buildMediaParts(options)
    this.events = parts.events
    this.availability = parts.availability
    this.files = parts.files
    this.store = parts.store
    this.repo = parts.jobRecords
    this.backend = parts.backend
    this.status = parts.status
    this.queue = parts.queue
    this.forwarding = options.platform === 'android' ? this.forwardingFor(options) : null
    this.jobs = this.forwarding?.jobs ?? parts.localJobs
    const wired = this.forwarding ? { workflows: null, capabilities: this.forwarding.capabilities } : this.localWorkflows(options)
    this.workflows = wired.workflows
    this.capabilities = wired.capabilities
    this.availabilityWatch = new AvailabilityWatch(options.clock, () => this.watchTick(), (line) => console.warn(line))
    const resolver = this.workflows?.resolver ?? PASS_THROUGH_RESOLVER
    this.intake = new JobIntake({ rules: { workflows: resolver }, jobs: this.jobs, lock: this.acceptanceLock })
    this.statusBoard = new MediaStatusBoard({ jobs: this.jobs, availability: this.availability, store: this.store, forwarding: this.forwarding, backend: () => options.config().mediaGeneration.backend })
  }

  /** The snapshot a subscriber gets first: the jobs' snapshot and the status (MGEN-C-041, MGEN-C-112). */
  async snapshot(viewer: MediaCredential): Promise<Record<string, unknown>> {
    return { ...(await this.jobs.snapshot(viewer)), status: await this.statusBoard.read(viewer) }
  }

  /** `mgwf.capabilities { change: 'snapshot' }`, sent right after `mgen.snapshot` (MGWF-C-060.4); nothing when the
   *  read cannot be made (a forwarding device whose host is out of reach). */
  async workflowSnapshot(): Promise<{ event: string; data: Record<string, unknown> }[]> {
    const read = await this.capabilities.read()
    return read.ok ? [{ event: 'mgwf.capabilities', data: { change: 'snapshot', capabilities: read.capabilities } }] : []
  }

  /** One watch tick: the availability read publishes a change, and the workflows follow a ready transition. */
  private async watchTick(): Promise<void> {
    if (this.workflows) await this.workflows.catalog.capabilities()
    else await this.jobs.availability()
  }

  /** What follows a chat write that left items or jobs unreferenced (MGEN-C-053). */
  orphanFollower(): OrphanFollower {
    const forwarding = this.forwarding
    return forwarding ? (deleted) => forwarding.afterChatWrite(deleted) : cancelUnreferencedJobs(this.queue, this.store)
  }

  /** Boot recovery (MGEN-C-044, MGEN-C-050.4, MSTI-C-102): what a store the daemon stopped during left is removed with
   *  its files and temporary files, every job that had not ended is recorded as interrupted, and request keys stay
   *  taken by their records. */
  recover(): void {
    this.store.recoverStopped()
    this.files.clearTemp()
    const now = this.options.clock.now()
    for (const record of this.repo.unfinished()) {
      this.repo.save({ ...record, state: 'interrupted', timestamps: { ...record.timestamps, interrupted: now } })
    }
    for (const key of this.repo.requestKeys()) this.queue.rememberKey(key.id, key.credential, key.requestKey)
  }

  /** Stops taking work; the running job's backend work and saving end so the daemon stop never waits on them. */
  stop(): void {
    this.availabilityWatch.stop()
    this.workflows?.downloads.stop()
    this.forwarding?.stop()
    this.queue.stop()
    this.backend.close()
  }

  /** Resolves once work the stop let finish has ended: a forwarding device's delete under way (ERRS-C-006.6). */
  settled(): Promise<void> {
    return this.forwarding?.settled() ?? Promise.resolve()
  }

  private localWorkflows(options: MediaModuleOptions): { workflows: WorkflowsModule; capabilities: CapabilitiesSource } {
    const workflows = this.workflowsFor(options)
    return { workflows, capabilities: localCapabilities(workflows.catalog) }
  }

  private workflowsFor(options: MediaModuleOptions): WorkflowsModule {
    return new WorkflowsModule({
      dataDir: options.dataDir,
      manifestPath: options.workflowManifest,
      activeChoices: options.activeWorkflows,
      availability: () => this.jobs.availability(),
      nodeListing: (signal) => this.backend.nodeListing(signal),
      events: this.events,
      random: options.random,
      log: (line) => console.info(line),
      modelFiles: options.modelFiles,
      comfy: () => {
        const c = options.config().comfyui
        return { url: c.url, gatePath: c.gatePath, workingFolder: c.workingFolder }
      },
      lock: this.acceptanceLock,
      liveJobModes: () => this.queue.order().flatMap((id) => this.queue.book.liveJob(id)?.record.mode ?? []),
      clock: options.clock,
    })
  }

  private forwardingFor(options: MediaModuleOptions): Forwarding {
    const forwarding = new Forwarding({ db: options.db.handle, config: options.config, clock: options.clock, store: this.store, events: this.events, availability: this.availability, status: this.status })
    forwarding.start()
    return forwarding
  }
}
