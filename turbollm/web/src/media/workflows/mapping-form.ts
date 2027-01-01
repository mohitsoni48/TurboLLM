// The mapping step's state as pure data (MGWF-C-043-046): the targets of each field, the range inputs as typed text,
// the frames per second, and the body a save sends. The daemon checks every rule; this only shapes what is entered.
import type { WorkflowField, WorkflowMode } from '@contract/media-workflows'
import type { FrameSettings, MappingTargets, NodeList, RangeEntry, SavedSettings, StagedFile } from '../../lib/mgwf-api'
import { FIELD_ORDER } from './mgwf-text'

export const RANGED: readonly WorkflowField[] = ['width', 'height', 'length', 'seed', 'steps']

export type RangeText = { min: string; max: string; default: string }

export interface MappingForm {
  mapping: Record<WorkflowField, [string, string][]>
  ranges: Partial<Record<WorkflowField, RangeText>>
  fps: string
}

export const isVideo = (mode: WorkflowMode): boolean => mode === 'text_to_video' || mode === 'image_to_video'

const asText = (value: number | null | undefined): string => (value === null || value === undefined ? '' : String(value))

/** The form a staged file starts with: the mapping given (an edit, a replacement) or the proposal for `mode`. */
export function startForm(staged: StagedFile, mode: WorkflowMode): MappingForm {
  const given: MappingTargets = staged.mapping ?? staged.proposals?.[mode] ?? {}
  const mapping = Object.fromEntries(FIELD_ORDER.map((field) => [field, [...(given[field] ?? [])]])) as MappingForm['mapping']
  const ranges: MappingForm['ranges'] = {}
  for (const field of RANGED) {
    const range: RangeEntry | undefined = staged.ranges?.[field]
    if (range) ranges[field] = { min: asText(range.min), max: asText(range.max), default: asText(range.default) }
  }
  return { mapping, ranges, fps: asText(staged.frames?.fps) }
}

export function withTarget(form: MappingForm, field: WorkflowField, target: [string, string]): MappingForm {
  const current = form.mapping[field]
  if (current.some(([node, input]) => node === target[0] && input === target[1])) return form
  return { ...form, mapping: { ...form.mapping, [field]: [...current, target] } }
}

export function withoutTarget(form: MappingForm, field: WorkflowField, target: [string, string]): MappingForm {
  const kept = form.mapping[field].filter(([node, input]) => node !== target[0] || input !== target[1])
  return { ...form, mapping: { ...form.mapping, [field]: kept } }
}

export function withRange(form: MappingForm, field: WorkflowField, part: keyof RangeText, value: string): MappingForm {
  const current = form.ranges[field] ?? { min: '', max: '', default: '' }
  return { ...form, ranges: { ...form.ranges, [field]: { ...current, [part]: value } } }
}

/** What Save sends: every field's targets, the ranges of mapped ranged fields as numbers, and the fps in video modes. */
export function savedSettings(form: MappingForm, mode: WorkflowMode): SavedSettings {
  const ranges: NonNullable<SavedSettings['ranges']> = {}
  for (const field of RANGED) {
    const range = form.ranges[field]
    if (!range || form.mapping[field].length === 0) continue
    ranges[field] = numbers(range)
  }
  const fps = Number.parseFloat(form.fps)
  return { mapping: form.mapping, ranges, ...(isVideo(mode) && Number.isFinite(fps) ? { frames: { fps } } : {}) }
}

function numbers(range: RangeText): Partial<RangeEntry> {
  const entry: Partial<RangeEntry> = {}
  for (const part of ['min', 'max', 'default'] as const) {
    const value = Number.parseFloat(range[part])
    if (Number.isFinite(value)) entry[part] = value
  }
  return entry
}

/** Every node input a target can be, labelled by node title (as text) or type. */
export function targetChoices(nodes: NodeList): { node: string; input: string; label: string }[] {
  return Object.entries(nodes).flatMap(([node, entry]) => entry.inputs.map((input) => ({ node, input, label: `${nodeLabel(nodes, node)} ${node} · ${input}` })))
}

export function nodeLabel(nodes: NodeList, node: string): string {
  const entry = nodes[node]
  return entry ? (entry.title ?? entry.type) : node
}

export type { FrameSettings }
