// The shipped default manifest (MGWF-C-102): the target ComfyUI version and one entry per mode with its graph,
// mapping, model files, its model's native size (MGWF-C-066.1) and, optionally, ranges, defaults, presets and frame
// settings. Missing ranges come from the Values table, missing presets by the rule of MGWF-C-066, other
// defaults from the graph's value at the field's first target (SF-34).
import { isMode, type Mode, MODES } from '../../domain/values'
import type { Graph, Target } from './graph'
import type { EnteredRange, FrameRule } from './ranges'
import type { RangedField, Size, WorkflowField } from './values'
import { fullMapping, type ModelFileEntry, type SizePreset, settleFields, type WorkflowRecord } from './workflow-record'

export interface Manifest {
  comfyuiVersion: string
  defaults: Record<Mode, WorkflowRecord>
}

interface RawModel {
  name: string
  folder_kind: string
  bytes: number
  sha256: string
  address: string
  licence: string
}

interface RawEntry {
  id: string
  version: number
  name: string
  graph: Graph
  mapping: Partial<Record<WorkflowField, Target[]>>
  models: RawModel[]
  native?: Size | null
  presets?: SizePreset[]
  ranges?: Partial<Record<RangedField, EnteredRange>>
  frames_per_second?: number
  frame_rule?: FrameRule
  multiple?: number
}

/** Reads a manifest's JSON; a manifest that is not one entry per mode stops the boot (a packaging mistake). */
export function readManifest(json: unknown): Manifest {
  const raw = json as { comfyui_version?: unknown; defaults?: unknown }
  if (!Array.isArray(raw?.defaults)) throw new Error('the workflow manifest has no defaults list')
  const defaults = {} as Record<Mode, WorkflowRecord>
  for (const entry of raw.defaults as RawEntry[]) {
    const mode = entry.id?.startsWith('default.') ? entry.id.slice('default.'.length) : ''
    if (!isMode(mode)) throw new Error(`the workflow manifest entry ${String(entry.id)} names no mode`)
    defaults[mode] = defaultRecord(mode, entry)
  }
  const missing = MODES.filter((mode) => !defaults[mode])
  if (missing.length > 0) throw new Error(`the workflow manifest has no default for ${missing.join(', ')}`)
  return { comfyuiVersion: String(raw.comfyui_version ?? ''), defaults }
}

function defaultRecord(mode: Mode, entry: RawEntry): WorkflowRecord {
  const native = entry.native
  if (!native) throw new Error(`the workflow manifest entry ${entry.id} states no native size`)
  const mapping = fullMapping(entry.mapping)
  const frames = entry.frames_per_second === undefined && entry.frame_rule === undefined ? undefined : { fps: entry.frames_per_second, rule: entry.frame_rule }
  const outcome = settleFields('default', mode, entry.graph, mapping, {
    ...(entry.ranges ? { ranges: entry.ranges } : {}),
    ...(frames ? { frames: definedFrames(frames) } : {}),
    ...(entry.multiple === undefined ? {} : { multiple: entry.multiple }),
  }, { native, presets: entry.presets ?? null })
  if (!outcome.ok) throw new Error(`the workflow manifest entry ${entry.id} has a range outside the allowed bounds`)
  return { id: entry.id, kind: 'default', mode, name: entry.name, version: entry.version, graph: entry.graph, mapping, ...outcome.settled, native: { width: native.width, height: native.height }, models: entry.models.map(modelOf) }
}

function definedFrames(frames: { fps: number | undefined; rule: FrameRule | undefined }): { fps?: number; rule?: FrameRule } {
  return { ...(frames.fps === undefined ? {} : { fps: frames.fps }), ...(frames.rule === undefined ? {} : { rule: frames.rule }) }
}

function modelOf(model: RawModel): ModelFileEntry {
  return { name: model.name, folderKind: model.folder_kind, bytes: model.bytes, sha256: model.sha256, address: model.address, licence: model.licence }
}
