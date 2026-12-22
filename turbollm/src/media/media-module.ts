// The media generation module as the daemon wires it (MGEN-C-100-115): its schema and storage, the event hub, the
// selected backend, the queue and its runner, boot recovery and stop. Routes and the event channel reach it through
// `jobs` and `store`; the boot passes the platform's backends and, for tests, a clock.
import { ComfyLauncher } from './backend/comfyui/comfy-launcher'
import { ComfyBackend } from './backend/comfyui/comfyui-backend'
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
import type { WorkflowCatalogue } from './queue/workflows'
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
  /** The workflow a job of each mode runs (MGEN-C-013.4). */
  workflowFor: WorkflowCatalogue
}

/** A GPU hold for a daemon without one (no chat engines to free): taken and given back at once. */
export const NO_GPU_HOLD: QueueGpuHold = { acquire: async () => undefined, release: () => undefined, renew: () => undefined, stop: () => undefined }

export class MediaModule {
  readonly events = new MediaEventHub()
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
  /** The workflow a submitted job of each mode runs. */
  readonly workflowFor: WorkflowCatalogue
  private readonly files: MediaFiles
  private readonly repo: JobRepository

  constructor(private readonly options: MediaModuleOptions) {
    ensureMediaSchema(options.db.handle)
    this.workflowFor = options.workflowFor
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
    const local = new MediaJobs({ backend: this.backend, queue: this.queue, status: this.status, events: this.events, media: this.store.repo, clock: options.clock })
    this.forwarding = options.platform === 'android' ? this.forwardingFor(options) : null
    this.jobs = this.forwarding?.jobs ?? local
    this.statusBoard = new MediaStatusBoard({ jobs: this.jobs, store: this.store, forwarding: this.forwarding, backend: () => options.config().mediaGeneration.backend })
    this.events.subscribe(this.statusBoard)
  }

  /** The snapshot a subscriber gets first: the jobs' snapshot and the status (MGEN-C-041, MGEN-C-112). */
  async snapshot(viewer: MediaCredential): Promise<Record<string, unknown>> {
    return { ...(await this.jobs.snapshot(viewer)), status: await this.statusBoard.read(viewer) }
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
    this.forwarding?.stop()
    this.queue.stop()
    this.backend.close()
  }

  private forwardingFor(options: MediaModuleOptions): Forwarding {
    const forwarding = new Forwarding({ db: options.db.handle, config: options.config, clock: options.clock, store: this.store, events: this.events, status: this.status })
    forwarding.start()
    return forwarding
  }

  private backendTable(): Map<string, MediaBackend> {
    const config = this.options.config
    const comfy = new ComfyBackend(() => {
      const c = config()
      return { url: c.comfyui.url, sharesGpu: resolvedSharesGpu(c), startCommand: c.comfyui.startCommand, workingFolder: c.comfyui.workingFolder }
    }, new ComfyLauncher(this.options.clock))
    return new Map<string, MediaBackend>([['comfyui', comfy], ...Object.entries(this.options.backends)])
  }
}
