// The one authority over workflows on the media host (MGWF-C-001-005, MGWF-C-010-012, MGWF-C-050, MGWF-C-060): the
// shipped defaults with the version in effect per mode, the imported records, the active choice per mode, readiness
// of each against the shared node listing, and the capabilities read every client and the chat panel use. Every
// change goes out whole as `mgwf.capabilities` on the media event hub.
import type { CapabilitiesChange, ModeCapabilities, ModeModels, WorkflowCapabilities, WorkflowCapability } from '../../contract/media-workflows'
import type { MediaEventSink } from '../events/media-event-hub'
import { type Mode, MODES } from '../domain/values'
import { workflowCapability } from './domain/capability'
import type { Manifest } from './domain/manifest'
import { computeReadiness, type Readiness } from './domain/readiness'
import { versionInEffect } from './domain/version-in-effect'
import type { WorkflowRecord } from './domain/workflow-record'
import type { DefaultsInEffect } from './defaults-in-effect'
import type { NodeListingState } from './node-listing'
import type { WorkflowStore } from './workflow-store'

/** One workflow with its readiness now. */
export interface WorkflowNow {
  record: WorkflowRecord
  readiness: Readiness
}

/** A mode's default: the version in effect and a newer shipped one waiting for its models. */
export interface DefaultNow extends WorkflowNow {
  waiting: WorkflowNow | null
}

export interface ActiveChoices {
  read(): Readonly<Record<string, string>>
  write(mode: Mode, workflowId: string | null): void
}

/** The model side of a mode's row (downloads, manual lists, removal), given its workflows now. */
export interface ModeModelsSource {
  modelsOf(mode: Mode, view: { defaultNow: DefaultNow; active: WorkflowNow; imported: WorkflowNow[] }): ModeModels
}

export interface CatalogDeps {
  manifest: Manifest
  store: WorkflowStore
  defaults: DefaultsInEffect
  listing: NodeListingState
  activeChoices: ActiveChoices
  events: MediaEventSink
  log(line: string): void
}

export class WorkflowCatalog {
  private lastPublished = ''
  private lastVersions = ''
  private models: ModeModelsSource | null = null

  constructor(private readonly deps: CatalogDeps) {}

  /** Wires the model side once the download services exist (they read the catalog in turn). */
  attachModels(models: ModeModelsSource): void {
    this.models = models
  }

  get listing(): NodeListingState {
    return this.deps.listing
  }

  get store(): WorkflowStore {
    return this.deps.store
  }

  /** The capabilities read: availability is read first, so a backend that became ready is noticed (MGWF-C-011). */
  async capabilities(): Promise<WorkflowCapabilities> {
    if (await this.deps.listing.follow()) this.publish('readiness')
    return this.read()
  }

  /** Fetches a fresh listing and publishes what changed (Check again, a finished download, MGWF-C-011.2). */
  async recheck(): Promise<void> {
    await this.deps.listing.recheck()
    this.publish('readiness')
  }

  /** The read as it stands, with no backend call (the event channel's snapshot). */
  read(): WorkflowCapabilities {
    const modes = {} as Record<Mode, ModeCapabilities>
    for (const mode of MODES) modes[mode] = this.modeRead(mode)
    if (this.lastVersions === '') this.lastVersions = defaultVersions(modes)
    return { host: null, modes }
  }

  /** Publishes the read when it differs from the last one sent; a changed default version is `version_in_effect`. */
  publish(change: CapabilitiesChange): void {
    const capabilities = this.read()
    const text = JSON.stringify(capabilities)
    if (text === this.lastPublished) return
    this.lastPublished = text
    const versions = defaultVersions(capabilities.modes)
    const versionChanged = versions !== this.lastVersions
    this.lastVersions = versions
    const sent = versionChanged ? 'version_in_effect' : change
    this.deps.events.publish({ name: 'mgwf.capabilities', credential: null, data: { change: sent, capabilities } })
  }

  readinessOf(record: Pick<WorkflowRecord, 'graph' | 'models'>): Readiness {
    return computeReadiness({ graph: record.graph, listing: this.deps.listing.current(), manifestModels: record.models })
  }

  /** The default of a mode now (MGWF-C-005, MGWF-C-101); a decision made while the backend is ready is kept. */
  defaultNow(mode: Mode): DefaultNow {
    const shipped = this.deps.manifest.defaults[mode]
    const stored = this.deps.defaults.read(mode)
    const kept = stored.keptCopy && stored.keptCopy.version !== shipped.version ? stored.keptCopy : null
    const shippedReadiness = this.readinessOf(shipped)
    const keptReadiness = kept ? this.readinessOf(kept) : null
    const backendReady = this.deps.listing.current() !== null
    const decision = versionInEffect({
      backendReady,
      shipped: { version: shipped.version, readiness: shippedReadiness.state },
      kept: kept && keptReadiness ? { version: kept.version, readiness: keptReadiness.state } : null,
      lastDecision: stored.lastDecision,
    })
    const keptInEffect = kept !== null && keptReadiness !== null && decision.inEffect === kept.version
    const inEffect: WorkflowNow = keptInEffect ? { record: kept, readiness: keptReadiness } : { record: shipped, readiness: shippedReadiness }
    if (backendReady) this.deps.defaults.write(mode, { keptCopy: inEffect.record, lastDecision: inEffect.record.version })
    else if (stored.keptCopy === null) this.deps.defaults.write(mode, { keptCopy: shipped, lastDecision: null })
    return { ...inEffect, waiting: keptInEffect ? { record: shipped, readiness: shippedReadiness } : null }
  }

  /** The imported workflows of a mode, by name. */
  importedOf(mode: Mode): WorkflowNow[] {
    return this.deps.store
      .all()
      .filter((record) => record.mode === mode)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((record) => ({ record, readiness: this.readinessOf(record) }))
  }

  /** The active workflow ID of a mode; one that no longer exists in the mode reads as the default (MGWF-C-101). */
  activeId(mode: Mode): string {
    const chosen = this.deps.activeChoices.read()[mode]
    const record = chosen ? this.deps.store.get(chosen) : null
    return record && record.mode === mode ? record.id : `default.${mode}`
  }

  chooseActive(mode: Mode, workflowId: string): boolean {
    const isDefault = workflowId === `default.${mode}`
    const record = isDefault ? null : this.deps.store.get(workflowId)
    if (!isDefault && record?.mode !== mode) return false
    this.deps.activeChoices.write(mode, isDefault ? null : workflowId)
    this.deps.log(`[workflows] active ${mode}: ${workflowId}`)
    this.publish('active')
    return true
  }

  /** A mode's default now, its imported workflows and the active one. */
  modeView(mode: Mode): { defaultNow: DefaultNow; active: WorkflowNow; imported: WorkflowNow[] } {
    const defaultNow = this.defaultNow(mode)
    const imported = this.importedOf(mode)
    const activeId = this.activeId(mode)
    return { defaultNow, imported, active: imported.find((workflow) => workflow.record.id === activeId) ?? defaultNow }
  }

  private modeRead(mode: Mode): ModeCapabilities {
    const { defaultNow, imported, active } = this.modeView(mode)
    const activeId = active.record.id
    const waiting: WorkflowCapability['waiting'] = defaultNow.waiting ? { version: defaultNow.waiting.record.version, readiness: defaultNow.waiting.readiness } : null
    return {
      active: activeId,
      workflows: [workflowCapability(defaultNow.record, defaultNow.readiness, waiting), ...imported.map((w) => workflowCapability(w.record, w.readiness))],
      models: this.models?.modelsOf(mode, { defaultNow, active, imported }) ?? NO_MODELS,
    }
  }
}

/** The version in effect of each mode's default, as one comparable text. */
function defaultVersions(modes: Record<Mode, ModeCapabilities>): string {
  return MODES.map((mode) => modes[mode].workflows[0]?.version ?? 0).join(',')
}

const NO_MODELS: ModeModels = { route: null, manualReason: null, manualFiles: [], manual: [], download: null, removable: false }
