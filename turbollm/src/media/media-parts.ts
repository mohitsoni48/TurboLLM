// The media module's parts, built in dependency order (MSTI-C-105, MGAP-RP-9): each part is created after the parts
// it needs and gets them ready, so no part reaches another through a reference assigned later. The queue model
// exists before the job book and the queue status that read it, and the backend availability before the starter and
// the jobs that report through it; the one availability owner (CHEF-C-108) before the probe that reports to it.
import { AvailabilityOwner } from './availability-owner'
import { ComfyLauncher } from './backend/comfyui/comfy-launcher'
import { ComfyBackend } from './backend/comfyui/comfyui-backend'
import { BackendSwitch } from './backend/backend-switch'
import type { MediaBackend } from './backend/contract'
import { QueueModel } from './domain/queue-model'
import { MGEN_LIMITS } from './domain/values'
import { MediaEventHub } from './events/media-event-hub'
import { JobLog } from './job-log'
import { MediaJobs } from './media-jobs'
import type { MediaModuleOptions } from './media-module'
import { BackendAvailability } from './queue/backend-availability'
import { BackendStarter } from './queue/backend-starter'
import { GenerationQueue, waitingJobs } from './queue/generation-queue'
import { JobBook } from './queue/job-book'
import { JobRepository } from './queue/job-repository'
import { JobRunner } from './queue/job-runner'
import { QueueStatus } from './queue/queue-status'
import { resolvedSharesGpu } from './shares-gpu'
import { MediaFiles } from './store/media-files'
import { ensureMediaSchema } from './store/media-schema'
import { MediaStore } from './store/media-store'

export interface MediaParts {
  events: MediaEventHub
  /** The one owner of availability: every probe reports to it, and it alone publishes it (CHEF-C-108). */
  availability: AvailabilityOwner
  files: MediaFiles
  store: MediaStore
  jobRecords: JobRepository
  backend: BackendSwitch
  status: QueueStatus
  queue: GenerationQueue
  /** The jobs of this machine's own queue. */
  localJobs: MediaJobs
}

export function buildMediaParts(options: MediaModuleOptions): MediaParts {
  ensureMediaSchema(options.db.handle)
  const events = new MediaEventHub()
  const files = new MediaFiles(options.dataDir)
  const store = new MediaStore(options.db, files, options.clock, events, (line) => process.stderr.write(`${line}\n`))
  const jobRecords = new JobRepository(options.db.handle)
  const backend = new BackendSwitch(backendTable(options), () => options.config().mediaGeneration.backend)
  const log = new JobLog({ capturesBodies: () => options.config().requestLog.captureBodies, write: (line) => console.info(line) })
  const model = new QueueModel({ maxJobs: MGEN_LIMITS.queueMaxJobs })
  const book = new JobBook({ repo: jobRecords, clock: options.clock, events, log, aheadOf: (id) => model.aheadOf(id) })
  const status = new QueueStatus(events, () => waitingJobs(model, book))
  const owner = new AvailabilityOwner(events)
  const availability = new BackendAvailability(backend, owner)
  const starter = new BackendStarter(backend, availability, book)
  const queue = new GenerationQueue({
    backend,
    book,
    model,
    runner: new JobRunner(book, store, backend, () => options.gpu.renew()),
    hold: options.gpu,
    clock: options.clock,
    startBackend: (job) => starter.ready(job),
    listener: { submitted: () => status.apply('submit'), ended: () => status.apply('end'), started: () => status.publish() },
  })
  const localJobs = new MediaJobs({ availability, queue, status, media: store.repo })
  return { events, availability: owner, files, store, jobRecords, backend, status, queue, localJobs }
}

function backendTable(options: MediaModuleOptions): Map<string, MediaBackend> {
  const config = options.config
  const comfy = new ComfyBackend(() => {
    const c = config()
    return { url: c.comfyui.url, sharesGpu: resolvedSharesGpu(c), startCommand: c.comfyui.startCommand, workingFolder: c.comfyui.workingFolder }
  }, new ComfyLauncher(options.clock), options.comfyDeadlines)
  return new Map<string, MediaBackend>([['comfyui', comfy], ...Object.entries(options.backends)])
}
