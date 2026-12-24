// mgwf_manifest_entry over domain/manifest-check.ts (plan R18.2, "Manifest check"): every entry of a manifest states
// its model's native size, every image-mode entry's presets follow it by the rule of MGWF-C-066, and its graph holds
// its default preset's size at the first width and height targets. Each case applies its changes to a committed
// fixture manifest the way tools/reference/mgwf_manifest_entry.py does, then checks the raw JSON.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changedManifest, type ManifestChange, type ManifestProblem, nativeSizeProblemsOf } from './test-support/manifest-native'
import { fixtureManifest, loadMgwfVectors, mgwfCaseCriteria, mgwfVectorTestName } from './test-support/mgwf-spec'

const vectors = loadMgwfVectors<{ manifest: string; changes: ManifestChange[] }, { problems: ManifestProblem[] }>('mgwf_manifest_entry')

for (const entry of vectors.cases) {
  test(mgwfVectorTestName(vectors, entry), async () => {
    const manifest = changedManifest(fixtureManifest(entry.input.manifest), entry.input.changes)
    const problems = await nativeSizeProblemsOf(manifest, mgwfCaseCriteria(vectors, entry))
    assert.deepEqual({ problems }, entry.expect)
  })
}
