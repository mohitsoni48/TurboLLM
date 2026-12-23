// The media generation module as the daemon wires it (MGEN-C-100-115): its schema and storage, the event hub, the
// selected backend, the queue and its runner, boot recovery and stop. Routes and the event channel reach it through
// `jobs` and `store`; the boot passes the platform's backends and, for tests, a clock.
import { AvailabilityOwner } from './availability-owner'
import { ComfyLauncher } from './backend/comfyui/comfy-launcher'
import { ComfyBackend } from './backend/comfyui/comfyui-backend'
import type { ComfyDeadlines } from './backend/comfyui/comfyui-client'
import { BackendSwitch } from './backend/backend-switch'
import type { MediaBackend } from './backend/contract'
import type { MediaClock } from './clock'
import { MediaEventHub } from './events/media-event-hub'
import { JobLog } from './job-log'
import { Forwarding } from './backend/forwarding/forwarding'
import type { JobService } from './job-service'
import { MediaJobs } from './media-jobs'
import { cancelUnreferencedJobs, type OrphanFollower } from './media-references'
import { BackendStarter } from './queue/backend-starter'
import { GenerationQueue, type QueueGpuHold } from './queue/generation-queue'
import { JobBook } from './queue/job-book'
import { JobRepository } from './queue/job-repository'
import { JobRunner } from './queue/job-runner'
import { QueueStatus } from './queue/queue-status'
import { AcceptanceLock } from './queue/acceptance-lock'
import { JobIntake } from './queue/job-intake'
import type { WorkflowDefinition } from './queue/workflows'
import type { Mode } from './domain/values'
import { PASS_THROUGH_RESOLVER } from './workflows/workflow-resolver'
import { WorkflowsModule } from './workflows/workflows-module'
import type { ModelFileDownloads } from './workflows/model-downloads'
import { AvailabilityWatch } from './workflows/availability-watch'
import type { ActiveChoices } from './workflows/workflow-catalog'
import { type CapabilitiesSource, localCapabilities } from './workflows/capabilities-source'
import { MediaFiles } from './store/media-files'
import { ensureMediaSchema } from './store/media-schema'
import { MediaStore } from './store/media-store'
import type { ConversationStore } from '../chat/db'
import type { Config, DeepReadonly } from '../config/config'
import type { MediaCredential } from './domain/access'
import { MediaStatusBoard } from './media-status'
import { resolvedSharesGpu } from './shares-gpu'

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
  /** Test builds only: a workflow taking its mode's place with the parent's resolution (MGEN-C-013.4). */
  legacyWorkflows: ReadonlyMap<Mode, WorkflowDefinition>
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
  readonly events = new MediaEventHub()
  /** The one owner of availability: every probe reports to it, and it alone publishes it (CHEF-C-108). */
  readonly availability = new AvailabilityOwner(this.events)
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
    ensureMediaSchema(options.db.handle)
    this.files = new MediaFiles(options.dataDir)
    this.store = new MediaStore(options.db, this.files, options.clock, this.events)
    this.repo = new JobRepository(options.db.handle)
    this.backend = new BackendSwitch(this.backendTable(), () => options.config().mediaGeneration.backend)
    const log = new JobLog({ capturesBodies: () => options.config().requestLog.captureBodies, write: (line) => console.info(line) })
    const book = new JobBook({ repo: this.repo, clock: options.clock, events: this.events, log, aheadOf: (id) => this.queue.aheadOf(id) })
    this.status = new QueueStatus(this.events, () => this.queue.waitingCount())
    const starter = new BackendStarter(this.backend, () => local, () => this.queue)
    this.queue = new GenerationQueue({
      backend: this.backend,
      book,
      runner: (jobs) => new JobRunner(jobs, this.store, this.backend, () => options.gpu.renew()),
      hold: options.gpu,
      clock: options.clock,
      startBackend: (job) => starter.ready(job),
      listener: { submitted: () => this.status.apply('submit'), ended: () => this.status.apply('end'), started: () => this.status.publish() },
    })
    const local = new MediaJobs({ availability: this.availability, backend: this.backend, queue: this.queue, status: this.status, events: this.events, media: this.store.repo, clock: options.clock })
    this.forwarding = options.platform === 'android' ? this.forwardingFor(options) : null
    this.jobs = this.forwarding?.jobs ?? local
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

  /** Boot recovery (MGEN-C-044, MGEN-C-050.4): temporary files of an interrupted save are removed, every job that had
   *  not ended is recorded as interrupted, and request keys stay taken by their records. */
  async recover(): Promise<void> {
    await this.files.clearTemp()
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

  private localWorkflows(options: MediaModuleOptions): { workflows: WorkflowsModule; capabilities: CapabilitiesSource } {
    const workflows = this.workflowsFor(options)
    return { workflows, capabilities: localCapabilities(workflows.catalog) }
  }

  private workflowsFor(options: MediaModuleOptions): WorkflowsModule {
    return new WorkflowsModule({
      dataDir: options.dataDir,
      manifestPath: options.workflowManifest,
      legacy: options.legacyWorkflows,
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
    })
  }

  private forwardingFor(options: MediaModuleOptions): Forwarding {
    const forwarding = new Forwarding({ db: options.db.handle, config: options.config, clock: options.clock, store: this.store, events: this.events, availability: this.availability, status: this.status })
    forwarding.start()
    return forwarding
  }

  private backendTable(): Map<string, MediaBackend> {
    const config = this.options.config
    const comfy = new ComfyBackend(() => {
      const c = config()
      return { url: c.comfyui.url, sharesGpu: resolvedSharesGpu(c), startCommand: c.comfyui.startCommand, workingFolder: c.comfyui.workingFolder }
    }, new ComfyLauncher(this.options.clock), this.options.comfyDeadlines)
    return new Map<string, MediaBackend>([['comfyui', comfy], ...Object.entries(this.options.backends)])
  }
}
