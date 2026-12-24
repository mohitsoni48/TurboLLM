// One workflow as the capabilities read shows it (MGWF-C-060, MGWF-C-061): every field with whether it is supported
// and its range, default and multiple; presets; frame settings; readiness; and a default's waiting version.
import type { FieldCapability, WorkflowCapability } from '../../../contract/media-workflows'
import type { Readiness } from './readiness'
import { WORKFLOW_FIELDS, type WorkflowField } from './values'
import { isSupported, type WorkflowRecord } from './workflow-record'

export function workflowCapability(record: WorkflowRecord, readiness: Readiness, waiting: WorkflowCapability['waiting'] = null): WorkflowCapability {
  return {
    id: record.id,
    kind: record.kind,
    name: record.name,
    version: record.version,
    readiness,
    fields: Object.fromEntries(WORKFLOW_FIELDS.map((field) => [field, fieldCapability(record, field)])) as Record<WorkflowField, FieldCapability>,
    presets: record.presets ? record.presets.map((preset) => ({ ...preset })) : null,
    native: record.native ? { ...record.native } : null,
    frames: record.frames ? { fps: record.frames.fps, rule: { ...record.frames.rule } } : null,
    waiting,
  }
}

function fieldCapability(record: WorkflowRecord, field: WorkflowField): FieldCapability {
  if (!isSupported(record, field)) return { supported: false }
  if (field === 'prompt' || field === 'negative_prompt' || field === 'input_image') return { supported: true }
  const range = record.ranges[field]
  if (!range) return { supported: false }
  const sized = field === 'width' || field === 'height'
  return { supported: true, min: range.min, max: range.max, default: range.default, ...(sized ? { multiple: record.multiple } : {}) }
}
