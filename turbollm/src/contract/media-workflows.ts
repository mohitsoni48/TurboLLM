// The workflow capabilities read (media-generation/workflows MGWF-C-060, MGWF-C-108): `GET
// /api/v1/media-generation/workflows/capabilities` (and the Turbo Link façade's), the `capabilities` of the
// `mgwf.capabilities` event, and the `mgwf.download` progress event. The Settings > Media generation > Workflows
// section and media-generation/chat's generation panel render from it. Types only.

export type WorkflowMode = 'text_to_image' | 'text_to_video' | 'image_to_image' | 'image_to_video'

export type WorkflowField = 'prompt' | 'negative_prompt' | 'input_image' | 'width' | 'height' | 'length' | 'seed' | 'steps'

export type ReadinessState = 'ready' | 'models_missing' | 'nodes_missing' | 'invalid' | 'not_checked'

export type WorkflowCapabilities = {
  /** The media host's machine name when read through a forwarding device; null on the host itself. */
  host: string | null
  modes: Record<WorkflowMode, ModeCapabilities>
}

export type ModeCapabilities = {
  /** The workflow a submission naming no workflow uses. */
  active: string
  /** Default first, then imported by name. */
  workflows: WorkflowCapability[]
  /** Settings > Workflows only (chat ignores it): download route, manual lists, set progress, removal offer. */
  models: ModeModels
}

export type WorkflowCapability = {
  /** `default.<mode>` for a default, stable across versions. */
  id: string
  kind: 'default' | 'imported'
  name: string
  /** For a default: the version in effect. */
  version: number
  readiness: Readiness
  /** Every one of the eight fields, always present. */
  fields: Record<WorkflowField, FieldCapability>
  /** When width and height are supported: three presets, exactly one default. */
  presets: SizePreset[] | null
  /** Defaults: the native width and height of the model the manifest entry names (MGWF-C-066.1, MGWF-C-108); null
   *  for an imported workflow. Absent in the read of a host built before revision 18, so readers must not rely on it. */
  native?: { width: number; height: number } | null
  /** Video modes: frames per second and the frame rule (counts offset, offset + multiple, ...). */
  frames: { fps: number; rule: { multiple: number; offset: number } } | null
  /** Defaults only: a newer shipped version waiting for its models (MGWF-C-005). */
  waiting: { version: number; readiness: Readiness } | null
}

/** width, height: min, max, default (the default preset's side), multiple; length: min, max, default in seconds;
 *  seed: min, max, default null (drawn); steps: min, max, default; prompt, negative prompt, input image: supported. */
export type FieldCapability = { supported: false } | { supported: true; min?: number; max?: number; default?: number | null; multiple?: number }

export type SizePreset = { name: 'square' | 'portrait' | 'landscape'; width: number; height: number; default: boolean }

export type Readiness = {
  state: ReadinessState
  missingModels: { name: string; folderKind: string }[]
  missingNodes: string[]
  /** For `invalid`: the `mgwf.` string key of the reason (`mgwf.import.error.no_output`). */
  reason: string | null
}

/** A model file to place by hand, with the address it can be fetched from (null for an imported workflow). */
export type ManualFile = { name: string; folderKind: string; source: string | null }

/** One workflow of the mode whose missing files TurboLLM cannot place, with the `mgwf.manual.reason_*` key. */
export type ManualEntry = {
  workflowId: string
  reason: 'mgwf.manual.reason_remote' | 'mgwf.manual.reason_imported'
  files: ManualFile[]
}

/** The model side of a mode's row. `route`, `manualReason` and `manualFiles` summarise what the row offers for the
 *  workflow it is about (the active one, or the default while its models are missing); `manual` lists every workflow
 *  of the mode on the manual route. */
export type ModeModels = {
  /** `download` when TurboLLM can place the missing files, `manual` when the user must, null when nothing is missing. */
  route: 'download' | 'manual' | null
  manualReason: 'remote' | 'imported' | null
  manualFiles: ManualFile[]
  manual: ManualEntry[]
  /** The mode's set while it downloads, has failed or has just finished; else null. */
  download: DownloadSet | null
  /** Whether TurboLLM downloaded files for this mode that can be removed. */
  removable: boolean
}

export type DownloadFileFailure = 'network' | 'checksum' | 'insufficient_disk' | 'source_changed' | 'other'

export type DownloadFile = {
  downloadId: string
  name: string
  folderKind: string
  state: 'queued' | 'downloading' | 'paused' | 'failed' | 'verified' | 'cancelled'
  received: number
  total: number
  bytesPerSec: number
  failure: DownloadFileFailure | null
}

export type DownloadSet = {
  state: 'downloading' | 'paused' | 'failed' | 'done' | 'cancelled'
  received: number
  total: number
  /** 0 to 100, never lower than the percent sent before for this set. */
  percent: number
  files: DownloadFile[]
}

/** What changed in an `mgwf.capabilities` event; the first one after `mgen.snapshot` is `snapshot`. */
export type CapabilitiesChange = 'snapshot' | 'readiness' | 'active' | 'version_in_effect' | 'workflows' | 'models'

export type CapabilitiesEvent = { change: CapabilitiesChange; capabilities: WorkflowCapabilities }

/** `mgwf.download`: a mode's set progress, at most once a second per file. */
export type DownloadEvent = { mode: WorkflowMode; set: Omit<DownloadSet, 'files'>; files: DownloadFile[] }
