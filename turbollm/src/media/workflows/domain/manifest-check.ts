// The release check of a manifest's native sizes (MGWF-C-066.1, MGWF-C-066.4, MGWF-C-066.5, MGWF-C-102): every entry
// states its model's native size; an entry that makes an image lists the presets that size gives and its graph holds
// the default preset's size at its first width and height targets. It reads the raw JSON, so an entry the reader would
// refuse is reported rather than thrown.
import { isMode, makesVideo, type Mode } from '../../domain/values'
import type { Graph, Target } from './graph'
import { nativePresets } from './presets'
import { MGWF_VALUES, type Size, sideRange } from './values'
import type { SizePreset } from './workflow-record'

export type NativeSizeProblem = 'no_native_size' | 'presets_not_native' | 'graph_size_not_default_preset'

export interface ManifestProblem {
  mode: Mode
  problem: NativeSizeProblem
}

interface RawEntry {
  id?: unknown
  native?: Size | null
  presets?: SizePreset[] | null
  graph: Graph
  mapping: { width?: Target[]; height?: Target[] }
}

/** Every native size problem of a manifest's entries, in manifest order. */
export function nativeSizeProblems(manifestJson: unknown): ManifestProblem[] {
  const defaults = (manifestJson as { defaults?: unknown })?.defaults
  if (!Array.isArray(defaults)) throw new Error('the workflow manifest has no defaults list')
  return (defaults as RawEntry[]).flatMap((entry) => {
    const mode = modeOf(entry)
    return entryProblems(mode, entry).map((problem) => ({ mode, problem }))
  })
}

function modeOf(entry: RawEntry): Mode {
  const mode = typeof entry.id === 'string' && entry.id.startsWith('default.') ? entry.id.slice('default.'.length) : ''
  if (!isMode(mode)) throw new Error(`the workflow manifest entry ${String(entry.id)} names no mode`)
  return mode
}

function entryProblems(mode: Mode, entry: RawEntry): NativeSizeProblem[] {
  if (!entry.native) return ['no_native_size']
  if (makesVideo(mode)) return []
  const problems: NativeSizeProblem[] = []
  if (!presetsFollow(mode, entry.native, entry.presets ?? [])) problems.push('presets_not_native')
  if (!sameSize(graphSize(entry), defaultPresetSize(entry.presets ?? []))) problems.push('graph_size_not_default_preset')
  return problems
}

function presetsFollow(mode: Mode, native: Size, listed: readonly SizePreset[]): boolean {
  const range = sideRange(mode)
  const expected = nativePresets(native, { width: range, height: range, multiple: MGWF_VALUES.sizeMultiple })
  if (!expected.ok || listed.length !== expected.presets.length) return false
  return expected.presets.every((preset, index) => {
    const stated = listed[index]
    return stated.name === preset.name && stated.width === preset.width && stated.height === preset.height && stated.default === (preset.name === 'square')
  })
}

/** The literals at the first width and height targets, or null when either side is unmapped. */
function graphSize(entry: RawEntry): [unknown, unknown] | null {
  const width = entry.mapping.width?.[0]
  const height = entry.mapping.height?.[0]
  if (!width || !height) return null
  return [entry.graph[width[0]]?.inputs[width[1]], entry.graph[height[0]]?.inputs[height[1]]]
}

/** The size of the one preset marked default, or null when not exactly one is. */
function defaultPresetSize(presets: readonly SizePreset[]): [number, number] | null {
  const defaults = presets.filter((preset) => preset.default)
  return defaults.length === 1 ? [defaults[0].width, defaults[0].height] : null
}

function sameSize(a: [unknown, unknown] | null, b: [number, number] | null): boolean {
  return a === null || b === null ? a === b : a[0] === b[0] && a[1] === b[1]
}
