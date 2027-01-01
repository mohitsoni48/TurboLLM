// The release checks of MGWF-C-004 over a manifest and the workflows decision record (checks.md
// contract:mgwf-manifest-built-in-nodes, -licences, -matches-decision-record). Each check returns every problem it
// finds as a sentence naming the file, node or field, so a negative control can assert what was reported.
//
// The decision record format these checks read (docs/decisions/media-generation-workflows-defaults.md):
//
//   ## Allowed licences
//   - Apache-2.0
//   - MIT
//
//   ## Model files
//   - `mgwf_base_xl.safetensors`: Apache-2.0
//
//   ComfyUI version: v0.3.40
//   Signed off by: <owner name>, <YYYY-MM-DD>
//
// Section headings match case-insensitively; list items run to the next heading; prose elsewhere is ignored.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { srcPath } from '../../../test/test-support/seam'
import { type Manifest, mgwfFixturePath } from './mgwf-spec'

export const SHIPPED_MANIFEST = srcPath('media/workflows/manifest/default-workflows.json')
export const DECISION_RECORD = srcPath('../../docs/decisions/media-generation-workflows-defaults.md')

export interface DecisionRecord {
  allowedLicences: string[]
  modelLicences: Map<string, string>
  comfyuiVersion: string | null
  signOff: { name: string; date: string } | null
}

/** Reads a manifest file, failing with a sentence naming SF-27 when it is not there. */
export function readManifest(path: string): Manifest {
  if (!existsSync(path)) throw new Error(`no manifest at ${path} (SF-27: the default models are not decided yet)`)
  return JSON.parse(readFileSync(path, 'utf8')) as Manifest
}

/** The node types of the built-in listing a manifest names, resolved beside the manifest file. */
export function builtInNodeTypes(manifest: Manifest, manifestPath: string): Set<string> {
  const listingPath = join(dirname(manifestPath), manifest.built_in_listing)
  if (!existsSync(listingPath)) throw new Error(`the manifest's built-in listing ${listingPath} is not committed`)
  return new Set(Object.keys(JSON.parse(readFileSync(listingPath, 'utf8')) as Record<string, unknown>))
}

/** The fixture listing (`fixtures/object-info.json`), the negative controls' built-in listing. */
export function fixtureNodeTypes(): Set<string> {
  return new Set(Object.keys(JSON.parse(readFileSync(mgwfFixturePath('object-info.json'), 'utf8')) as Record<string, unknown>))
}

/** Node types not in the built-in listing, and mapping targets that name no node or input of their own graph. */
export function builtInNodeProblems(manifest: Manifest, builtIn: Set<string>): string[] {
  const problems: string[] = []
  for (const entry of manifest.defaults) {
    for (const [nodeId, node] of Object.entries(entry.graph)) {
      if (!builtIn.has(node.class_type)) problems.push(`${entry.id} node ${nodeId} uses ${node.class_type}, which is not built in`)
    }
    for (const [field, targets] of Object.entries(entry.mapping)) {
      for (const [nodeId, input] of targets ?? []) {
        if (!(input in (entry.graph[nodeId]?.inputs ?? {}))) problems.push(`${entry.id} maps ${field} to node ${nodeId} input ${input}, which its graph lacks`)
      }
    }
  }
  return problems
}

/** Model files whose licence is missing or not on the allowed list. */
export function licenceProblems(manifest: Manifest, allowed: readonly string[]): string[] {
  const problems: string[] = []
  for (const entry of manifest.defaults) {
    for (const model of entry.models) {
      if (!model.licence) problems.push(`${model.name} names no licence`)
      else if (!allowed.includes(model.licence)) problems.push(`${model.name} is under ${model.licence}, which is not on the decision record's list`)
    }
  }
  return problems
}

/** Differences between a manifest and the decision record, and a missing sign-off. */
export function recordMismatches(manifest: Manifest, record: DecisionRecord): string[] {
  const problems: string[] = []
  const manifestLicences = new Map(manifest.defaults.flatMap((entry) => entry.models.map((m) => [m.name, m.licence] as const)))
  for (const [name, licence] of manifestLicences) {
    const recorded = record.modelLicences.get(name)
    if (recorded === undefined) problems.push(`${name} is in the manifest but not in the decision record`)
    else if (recorded !== licence) problems.push(`${name} is under ${licence} in the manifest but ${recorded} in the decision record`)
  }
  for (const name of record.modelLicences.keys()) {
    if (!manifestLicences.has(name)) problems.push(`${name} is in the decision record but not in the manifest`)
  }
  if (record.comfyuiVersion !== manifest.comfyui_version) {
    problems.push(`ComfyUI version ${manifest.comfyui_version} in the manifest, ${record.comfyuiVersion ?? 'none'} in the decision record`)
  }
  if (!record.signOff) problems.push('the decision record carries no owner sign-off')
  return problems
}

export function readDecisionRecord(path = DECISION_RECORD): DecisionRecord {
  if (!existsSync(path)) throw new Error(`no decision record at ${path} (SF-27: the default models are not decided yet)`)
  return parseDecisionRecord(readFileSync(path, 'utf8'))
}

export function parseDecisionRecord(text: string): DecisionRecord {
  const modelLicences = new Map<string, string>()
  for (const item of sectionItems(text, 'model files')) {
    const match = /^`([^`]+)`\s*:\s*(\S.*)$/.exec(item)
    if (match) modelLicences.set(match[1], match[2].trim())
  }
  const signOff = /^Signed off by:\s*(\S[^,]*),\s*(\d{4}-\d{2}-\d{2})\s*$/m.exec(text)
  return {
    allowedLicences: sectionItems(text, 'allowed licences'),
    modelLicences,
    comfyuiVersion: /^ComfyUI version:\s*(\S+)\s*$/m.exec(text)?.[1] ?? null,
    signOff: signOff ? { name: signOff[1].trim(), date: signOff[2] } : null,
  }
}

/** The `- item` lines under a `## heading`, up to the next heading. */
function sectionItems(text: string, heading: string): string[] {
  const items: string[] = []
  let inside = false
  for (const line of text.split('\n')) {
    if (/^#{1,6}\s/.test(line)) inside = line.replace(/^#+\s*/, '').trim().toLowerCase() === heading
    else if (inside && /^\s*[-*]\s+/.test(line)) items.push(line.replace(/^\s*[-*]\s+/, '').trim())
  }
  return items
}

/** A decision record in the format above that matches `manifest`, for the negative controls. */
export function recordFor(manifest: Manifest, options: { allowed?: string[]; signed?: boolean } = {}): string {
  const files = new Map(manifest.defaults.flatMap((entry) => entry.models.map((m) => [m.name, m.licence] as const)))
  return [
    '# Media generation workflows: default models',
    '',
    '## Allowed licences',
    ...(options.allowed ?? ['Apache-2.0', 'MIT']).map((licence) => `- ${licence}`),
    '',
    '## Model files',
    ...[...files].map(([name, licence]) => `- \`${name}\`: ${licence}`),
    '',
    `ComfyUI version: ${manifest.comfyui_version}`,
    ...(options.signed === false ? [] : ['Signed off by: Test Owner, 2026-12-01']),
    '',
  ].join('\n')
}
