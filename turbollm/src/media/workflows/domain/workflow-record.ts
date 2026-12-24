// The workflow record (MGWF-C-101): a ComfyUI graph in API format plus what TurboLLM needs to run it for one mode.
// Defaults come from the shipped manifest on every start; imported records from the media host's private storage.
// The builders here settle a record's ranges, presets and frame settings from what was entered and what the file
// holds (MGWF-C-046, MGWF-C-061, SF-34).
import { makesVideo, type Mode } from '../../domain/values'
import { type Graph, inputsOf, isWholeNumber, type Target } from './graph'
import { workflowPresets } from './presets'
import { type EnteredRange, type FieldRangeResult, fieldRange, type FrameRule, frameSettings } from './ranges'
import { MGWF_VALUES, type PresetName, RANGED_FIELDS, type RangedField, type Size, WORKFLOW_FIELDS, type WorkflowField } from './values'

export interface ModelFileEntry {
  name: string
  folderKind: string
  bytes: number
  sha256: string
  address: string
  licence: string
}

export interface FieldRangeSetting {
  min: number
  max: number
  default: number | null
}

export interface WorkflowRecord {
  id: string
  kind: 'default' | 'imported'
  mode: Mode
  name: string
  version: number
  graph: Graph
  mapping: Record<WorkflowField, Target[]>
  ranges: Partial<Record<RangedField, FieldRangeSetting>>
  multiple: number
  presets: SizePreset[] | null
  frames: { fps: number; rule: FrameRule } | null
  /** Defaults only: the native size of the entry's model (MGWF-C-066.1); null for an imported workflow. */
  native: Size | null
  /** Defaults only: the model files the manifest lists. */
  models: ModelFileEntry[]
}

export type SizePreset = Size & { name: PresetName; default: boolean }

export type RecordMapping = Record<WorkflowField, Target[]>

/** A mapping with all eight fields, an absent field unmapped. */
export function fullMapping(mapping: Partial<Record<WorkflowField, readonly Target[]>>): RecordMapping {
  return Object.fromEntries(WORKFLOW_FIELDS.map((field) => [field, (mapping[field] ?? []).map(([node, input]) => [node, input] as Target)])) as RecordMapping
}

export function isSupported(record: Pick<WorkflowRecord, 'mapping'>, field: WorkflowField): boolean {
  return record.mapping[field].length > 0
}

/** The literal the file holds at a field's first target, when it is a whole number. */
export function fileValue(graph: Graph, mapping: RecordMapping, field: WorkflowField): number | null {
  const first = mapping[field][0]
  if (!first) return null
  const value = inputsOf(graph, first[0])[first[1]]
  return isWholeNumber(value) ? value : null
}

export interface SettledFields {
  ranges: Partial<Record<RangedField, FieldRangeSetting>>
  multiple: number
  presets: WorkflowRecord['presets']
  frames: WorkflowRecord['frames']
}

export type SettleOutcome = { ok: true; settled: SettledFields } | { ok: false; problems: Extract<FieldRangeResult, { refused: string }>[] }

export interface EnteredSettings {
  ranges?: Partial<Record<RangedField, EnteredRange>>
  frames?: { fps?: number; rule?: FrameRule }
  multiple?: number
}

/** What a default's manifest entry states about sizes (MGWF-C-066, MGWF-C-102); an imported workflow states nothing. */
export interface StatedSizes {
  native: Size | null
  /** Presets the entry lists; when absent they follow from the native size. */
  presets: SizePreset[] | null
}

const NOTHING_STATED: StatedSizes = { native: null, presets: null }

/** The ranges, presets and frame settings of a record from what was entered and what its file holds. */
export function settleFields(
  kind: 'default' | 'imported',
  mode: Mode,
  graph: Graph,
  mapping: RecordMapping,
  entered: EnteredSettings,
  stated: StatedSizes = NOTHING_STATED,
): SettleOutcome {
  const frames = makesVideo(mode) ? settledFrames(entered.frames) : null
  const { ranges, problems } = settledRanges(kind, mode, graph, mapping, entered, frames)
  if (problems.length > 0) return { ok: false, problems }
  const multiple = entered.multiple ?? MGWF_VALUES.sizeMultiple
  const presets = sizePresets({ kind, mode, graph, mapping, ranges, multiple, stated })
  if (presets) for (const side of ['width', 'height'] as const) sideDefault(ranges, side, presets)
  return { ok: true, settled: { ranges, multiple, presets, frames } }
}

function settledRanges(
  kind: 'default' | 'imported',
  mode: Mode,
  graph: Graph,
  mapping: RecordMapping,
  entered: EnteredSettings,
  frames: { fps: number; rule: FrameRule } | null,
): { ranges: Partial<Record<RangedField, FieldRangeSetting>>; problems: Extract<FieldRangeResult, { refused: string }>[] } {
  const problems: Extract<FieldRangeResult, { refused: string }>[] = []
  const ranges: Partial<Record<RangedField, FieldRangeSetting>> = {}
  const ranged = RANGED_FIELDS.filter((field) => isSupported({ mapping }, field) && (field !== 'length' || frames !== null))
  for (const field of ranged) {
    const result = rangeFor(kind, mode, field, entered.ranges?.[field] ?? {}, fileValue(graph, mapping, field), frames?.fps)
    if ('refused' in result) problems.push(result)
    else ranges[field] = { min: result.range[0], max: result.range[1], default: field === 'seed' ? null : result.default }
  }
  return { ranges, problems }
}

function settledFrames(entered: EnteredSettings['frames']): { fps: number; rule: FrameRule } {
  const settled = frameSettings({ ...(entered?.fps === undefined ? {} : { fps: entered.fps }), ...(entered?.rule === undefined ? {} : { frameRule: entered.rule }) })
  return { fps: settled.fps, rule: settled.frameRule }
}

function rangeFor(kind: 'default' | 'imported', mode: Mode, field: RangedField, entered: EnteredRange, file: number | null, fps: number | undefined): FieldRangeResult {
  const defaultLength = kind === 'default' && field === 'length'
  const values: EnteredRange = defaultLength
    ? { min: MGWF_VALUES.videoLengthS[0], max: MGWF_VALUES.videoLengthS[1], default: MGWF_VALUES.videoLengthDefaultS, ...entered }
    : entered
  return fieldRange({ mode, field, entered: values, fileValue: file ?? 0, ...(fps === undefined ? {} : { fps }) })
}

interface PresetSource {
  kind: 'default' | 'imported'
  mode: Mode
  graph: Graph
  mapping: RecordMapping
  ranges: SettledFields['ranges']
  multiple: number
  stated: StatedSizes
}

/** The presets of a workflow whose width and height are supported: the ones its manifest entry lists, else the rule's. */
function sizePresets({ kind, mode, graph, mapping, ranges, multiple, stated }: PresetSource): WorkflowRecord['presets'] {
  const { width, height } = ranges
  if (!width || !height) return null
  if (stated.presets) return stated.presets.map((preset) => ({ ...preset }))
  const fileWidth = fileValue(graph, mapping, 'width')
  const fileHeight = fileValue(graph, mapping, 'height')
  const fileSize = fileWidth !== null && fileHeight !== null ? { width: fileWidth, height: fileHeight } : null
  const offered = workflowPresets({ kind, mode, width: [width.min, width.max], height: [height.min, height.max], multiple, fileSize, native: stated.native })
  return offered.presets.map((preset) => ({ ...preset, default: preset.name === offered.default }))
}

function sideDefault(ranges: SettledFields['ranges'], side: 'width' | 'height', presets: NonNullable<WorkflowRecord['presets']>): void {
  const range = ranges[side]
  const preset = presets.find((p) => p.default)
  if (range && preset) ranges[side] = { ...range, default: preset[side] }
}
