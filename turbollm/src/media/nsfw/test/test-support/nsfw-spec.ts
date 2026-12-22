// The approved validation material of media-generation/nsfw-blur (specs/media-generation/nsfw-blur/): its vector files,
// the committed fixtures (checked against fixtures/manifest.json), the video fixtures written at test time by
// tools/reference/mgnb_fixtures.py with the host's ffmpeg, the Values table, and the test names that map a vector case
// back to the criterion IDs it proves.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sha256 } from '../../../test/test-support/store-fixture'
import type { MediaFile } from '../../../test/test-support/store-fixture'
import type { VectorCase, VectorFile } from '../../../test/test-support/vectors'
import { tmpDir } from '../../../../test-support/tmp'

const REPO = fileURLToPath(new URL('../../../../../../', import.meta.url))
const SPEC = join(REPO, 'specs', 'media-generation', 'nsfw-blur')
const VALIDATION = join(SPEC, 'validation')
const GENERATOR_DEADLINE_MS = 120_000

/** The Values table of common.md (the starting values; MGNB-C-109). */
export const MGNB_VALUES = {
  settingDefault: false,
  threshold: 0.5,
  sampleFrames: 8,
  judgeTimeoutS: 30,
  idleUnloadS: 300,
} as const

/** The classifier version the fake classifier's install manifest names (checks.md, Harness: fake-classifier). */
export const FAKE_VERSION = 'fake-1'

/** The Values table rows as common.md writes them, keyed without `value:` (`mgnb.threshold` → `0.5`). */
export function specValues(): Record<string, string> {
  const common = readFileSync(join(SPEC, 'common.md'), 'utf8')
  const values: Record<string, string> = {}
  for (const match of common.matchAll(/^\| `value:(mgnb\.[a-z_.]+)` \| ([^|]+) \|/gm)) values[match[1]] = match[2].trim()
  return values
}

export function loadNsfwVectors<I = Record<string, unknown>, E = Record<string, unknown>>(name: string): VectorFile<I, E> {
  return JSON.parse(readFileSync(join(VALIDATION, 'vectors', `${name}.json`), 'utf8')) as VectorFile<I, E>
}

interface FixtureManifest {
  sha256: Record<string, string>
  generated_at_test_time: { files: Record<string, { frame_scores: number[] }> }
}

function manifest(): FixtureManifest {
  return JSON.parse(readFileSync(join(VALIDATION, 'fixtures', 'manifest.json'), 'utf8')) as FixtureManifest
}

/** A committed image fixture, checked against the manifest's SHA-256 so a test never runs on drifted bytes. */
export function nsfwFixtureBytes(name: string): Buffer {
  const expected = manifest().sha256[name]
  assert.ok(expected, `fixtures/manifest.json lists no ${name}`)
  const bytes = readFileSync(join(VALIDATION, 'fixtures', name))
  assert.equal(sha256(bytes), expected, `${name} differs from fixtures/manifest.json`)
  return bytes
}

/** Copies a committed image fixture, checked against the manifest, to `path`. */
export function copyNsfwFixture(name: string, path: string): void {
  nsfwFixtureBytes(name)
  copyFileSync(join(VALIDATION, 'fixtures', name), path)
}

export function nsfwFixtureHash(name: string): string {
  return manifest().sha256[name]
}

/** A committed image fixture as a file to register or to have the test backend output. */
export function nsfwImage(name: string): MediaFile {
  return { bytes: nsfwFixtureBytes(name), filename: name, declaredType: 'image/png' }
}

/** Every frame's fake-classifier score of a video fixture, as the manifest lists it. */
export function videoFrameScores(name: string): number[] {
  const file = manifest().generated_at_test_time.files[name]
  assert.ok(file, `fixtures/manifest.json lists no video ${name}`)
  return file.frame_scores
}

const written = new Map<'dir', string>()

/** The video fixtures, written once per test process into a scratch directory by the generator (needs ffmpeg on the
 *  test host, SF-4); a generator failure fails the test that asked, naming why. */
export function nsfwVideo(name: string): MediaFile {
  let dir = written.get('dir')
  if (!dir) {
    dir = tmpDir('mgnb-videos-')
    const run = spawnSync('python3', ['-B', join(REPO, 'tools', 'reference', 'mgnb_fixtures.py'), '--videos', dir], { encoding: 'utf8', timeout: GENERATOR_DEADLINE_MS })
    assert.equal(run.status, 0, `tools/reference/mgnb_fixtures.py --videos failed (ffmpeg on PATH?): ${run.stderr}`)
    written.set('dir', dir)
  }
  return { bytes: readFileSync(join(dir, name)), filename: name, declaredType: 'video/mp4' }
}

const CRITERION_ID = /\bMGNB-[CW]-\d{3}(?:\.\d+)?\b/g
const LEADING_IDS = /^(?:MGNB-[A-Z]-\d{3}(?:\.\d+)?\s+)+/

/** `<criterion IDs> vector:<file>/<case> <label: note>`; the IDs come from the case note, which every nsfw-blur case
 *  starts with. Android IDs (`MGNB-A-*`) are not bound to this target. */
export function nsfwVectorTestName(file: VectorFile<unknown, unknown>, entry: VectorCase<unknown, unknown>, label?: string): string {
  const note = entry.note.replace(LEADING_IDS, '')
  return `${nsfwCaseCriteria(entry)} vector:${file.function}/${entry.id} ${label ? `${label}: ` : ''}${note}`
}

export function nsfwCaseCriteria(entry: VectorCase<unknown, unknown>): string {
  const ids = entry.note.match(CRITERION_ID) ?? []
  assert.ok(ids.length > 0, `vector case ${entry.id} names no bound criterion`)
  return ids.join(' ')
}
