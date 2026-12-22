// media-generation/workflows as the media module wires it on a media host: the shipped manifest, the imported
// store, the kept defaults, the active choices in config, the shared node listing, the catalog, editing and the
// resolver the parent's intake calls. A forwarding device has none of it: its media host resolves and is read.
import type { MediaEventSink } from '../events/media-event-hub'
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
}

export class WorkflowsModule {
  readonly catalog: WorkflowCatalog
  readonly editing: WorkflowEditing
  readonly resolver: CatalogResolver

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
  }
}
