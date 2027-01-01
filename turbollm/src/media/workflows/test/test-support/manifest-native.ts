// The manifest check of MGWF-C-066 and MGWF-C-102 for native sizes (plan R18.2, "Manifest check"): the planned pure
// `nativeSizeProblems` of domain/manifest-check.ts, and a copy of a manifest changed one way, as
// tools/reference/mgwf_manifest_entry.py changes it for its negative cases.
import assert from 'node:assert/strict'
import { seamFunction } from '../../../test/test-support/seam'
import type { Manifest, Mode } from './mgwf-spec'

export type NativeSizeProblem = 'no_native_size' | 'presets_not_native' | 'graph_size_not_default_preset'
export type ManifestProblem = { mode: Mode; problem: NativeSizeProblem }
type NativeSizeProblems = (manifest: unknown) => ManifestProblem[]

export interface ManifestChange {
  mode: Mode
  set: { native?: { width: number; height: number } | null; presets?: unknown[]; graph_size?: [number, number] }
}

/** The problems `domain/manifest-check.ts` reports for the raw JSON of `manifest`, as `{ mode, problem }` only. */
export async function nativeSizeProblemsOf(manifest: Manifest, criterion: string): Promise<ManifestProblem[]> {
  const check = await seamFunction<NativeSizeProblems>('media/workflows/domain/manifest-check.ts', 'nativeSizeProblems', criterion)
  return check(JSON.parse(JSON.stringify(manifest))).map(({ mode, problem }) => ({ mode, problem }))
}

/** A copy of `manifest` with each change applied: `native` and `presets` replaced, `graph_size` written into the
 *  entry's width and height targets. */
export function changedManifest(manifest: Manifest, changes: ManifestChange[]): Manifest {
  const copy = structuredClone(manifest)
  for (const change of changes) {
    const entry = copy.defaults.find((e) => e.id === `default.${change.mode}`)
    assert.ok(entry, `the manifest has no default for ${change.mode}`)
    const fields = entry as unknown as Record<string, unknown>
    for (const [key, value] of Object.entries(change.set)) {
      if (key === 'graph_size') writeGraphSize(entry, value as [number, number])
      else fields[key] = value
    }
  }
  return copy
}

function writeGraphSize(entry: Manifest['defaults'][number], [width, height]: [number, number]): void {
  for (const [field, side] of [['width', width], ['height', height]] as const) {
    for (const [nodeId, input] of entry.mapping[field] ?? []) entry.graph[nodeId].inputs[input] = side
  }
}

/** The size the graph holds at the entry's first width and height targets, or null when either side is unmapped. */
export function graphSize(entry: Manifest['defaults'][number]): [unknown, unknown] | null {
  const width = entry.mapping.width?.[0]
  const height = entry.mapping.height?.[0]
  if (!width || !height) return null
  return [entry.graph[width[0]]?.inputs[width[1]], entry.graph[height[0]]?.inputs[height[1]]]
}
