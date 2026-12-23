// media-generation/workflows as the media module wires it on a media host: the shipped manifest, the imported
// store, the kept defaults, the active choices in config, the shared node listing, the catalog, editing and the
// resolver the parent's intake calls. A forwarding device has none of it: its media host resolves and is read.
import type { MediaEventSink } from '../events/media-event-hub'
import type { AcceptanceLock } from '../queue/acceptance-lock'
import { type ComfySettings, comfyLocation } from './comfy-location'
import { DownloadedFiles } from './downloaded-files'
import { type ModelFileDownloads, ModelDownloads } from './model-downloads'
import { ModelRemoval } from './model-removal'
import type { MediaClock } from '../clock'
import type { Mode } from '../domain/values'
import type { WorkflowDefinition } from '../queue/workflows'
import { DefaultsInEffect } from './defaults-in-effect'
import { ImportStaging } from './import-staging'
import { NodeListingState } from './node-listing'
import { shippedManifest } from './shipped-manifest'
import { type ActiveChoices, WorkflowCatalog } from './workflow-catalog'
import { WorkflowEditing } from './workflow-editing'
import { CatalogResolver } from './workflow-resolver'
import { WorkflowStore } from './workflow-store'

export interface WorkflowsModuleDeps {
  dataDir: string
  /** Test builds only: a manifest file in place of the bundled one. */
  manifestPath?: string
  legacy: ReadonlyMap<Mode, WorkflowDefinition>
  activeChoices: ActiveChoices
  availability(): Promise<{ state: string }>
  nodeListing(signal: AbortSignal): Promise<Record<string, unknown> | null>
  events: MediaEventSink
  random: () => number
  log(line: string): void
  /** The download manager's model-file side; absent where the daemon has none (no model downloads then). */
  modelFiles?: ModelFileDownloads
  comfy(): ComfySettings
  lock: AcceptanceLock
  /** The modes of the jobs queued or running now. */
  liveJobModes(): Mode[]
  /** The media module's clock (DLSF-C-104). */
  clock: MediaClock
}

/** A daemon without a download manager: nothing downloads, and a start is refused. */
const NO_MODEL_FILES: ModelFileDownloads = {
  list: () => [],
  enqueueGroup: () => {
    throw new Error('this daemon has no download manager')
  },
  pause: () => false,
  resume: () => false,
  cancel: () => false,
}

export class WorkflowsModule {
  readonly catalog: WorkflowCatalog
  readonly editing: WorkflowEditing
  readonly resolver: CatalogResolver
  readonly downloads: ModelDownloads
  readonly removal: ModelRemoval

  constructor(deps: WorkflowsModuleDeps) {
    const listing = new NodeListingState({ availability: () => deps.availability(), fetch: (signal) => deps.nodeListing(signal), log: deps.log })
    this.catalog = new WorkflowCatalog({
      manifest: shippedManifest(deps.manifestPath),
      store: new WorkflowStore(deps.dataDir, deps.log),
      defaults: new DefaultsInEffect(deps.dataDir, deps.log),
      listing,
      activeChoices: deps.activeChoices,
      events: deps.events,
      log: deps.log,
    })
    this.editing = new WorkflowEditing(this.catalog, new ImportStaging(), deps.log)
    this.resolver = new CatalogResolver(this.catalog, deps.legacy, deps.random)
    const location = comfyLocation(deps.comfy)
    const record = new DownloadedFiles(deps.dataDir, deps.log)
    this.removal = new ModelRemoval({
      record,
      location,
      catalog: this.catalog,
      lock: deps.lock,
      setRunning: (mode) => this.downloads.setState(mode) === 'downloading',
      liveJobModes: deps.liveJobModes,
      log: deps.log,
    })
    this.downloads = new ModelDownloads({
      dataDir: deps.dataDir,
      catalog: this.catalog,
      files: deps.modelFiles ?? NO_MODEL_FILES,
      location,
      record,
      events: deps.events,
      removable: (mode) => this.removal.removable(mode),
      log: deps.log,
      clock: deps.clock,
    })
    this.catalog.attachModels(this.downloads)
  }
}
