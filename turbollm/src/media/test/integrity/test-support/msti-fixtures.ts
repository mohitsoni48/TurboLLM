// The fixtures of media-store-integrity checks.md (Harness: fixtures): the committed `video-small.webm` and
// `image-4096.png`, each checked against fixtures/manifest.json; the test-time `image-8mib-1.png` to `image-8mib-6.png`
// written once per test process by `tools/reference/msti_fixtures.py --large`; and the parent's and the API's fixtures
// the methods name.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpDir } from '../../../../test-support/tmp'
import type { MediaFile } from '../../test-support/store-fixture'
import { fixtureBytes } from '../../test-support/vectors'

const MSTI_FIXTURES = fileURLToPath(new URL('../../../../../../specs/media-store-integrity/validation/fixtures/', import.meta.url))
const API_FIXTURES = fileURLToPath(new URL('../../../../../../specs/media-generation/api/validation/fixtures/', import.meta.url))
const GENERATOR = fileURLToPath(new URL('../../../../../../tools/reference/msti_fixtures.py', import.meta.url))
const GENERATOR_DEADLINE_MS = 120_000

/** The test-time folder `--large` wrote, once per test process. */
const largeFolder = new Map<'dir', string>()

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** A committed fixture of this feature, checked against its manifest. */
export function mstiFixtureBytes(name: 'video-small.webm' | 'image-4096.png'): Buffer {
  const manifest = JSON.parse(readFileSync(join(MSTI_FIXTURES, 'manifest.json'), 'utf8')) as { sha256: Record<string, string> }
  const bytes = readFileSync(join(MSTI_FIXTURES, name))
  assert.equal(sha256Hex(bytes), manifest.sha256[name], `${name} differs from fixtures/manifest.json`)
  return bytes
}

/** `image-8mib-<n>.png` (n from 1 to 6), written by the generator's `--large` mode. */
export function largeImage(n: 1 | 2 | 3 | 4 | 5 | 6): MediaFile {
  const name = `image-8mib-${n}.png`
  return { bytes: readFileSync(join(largeDir(), name)), filename: name, declaredType: 'image/png' }
}

function largeDir(): string {
  const known = largeFolder.get('dir')
  if (known) return known
  const dir = tmpDir('msti-large-')
  const run = spawnSync('python3', ['-B', GENERATOR, '--large', dir], { encoding: 'utf8', timeout: GENERATOR_DEADLINE_MS })
  assert.equal(run.status, 0, `tools/reference/msti_fixtures.py --large failed: ${run.stderr}`)
  largeFolder.set('dir', dir)
  return dir
}

/** The API's `video-with-metadata.mp4` (16707 bytes). */
export function apiVideoBytes(): Buffer {
  return readFileSync(join(API_FIXTURES, 'video-with-metadata.mp4'))
}

export const FIXTURE_FILES = {
  outputWithMetadata: (): MediaFile => ({ bytes: fixtureBytes('output-with-metadata.png'), filename: 'output-with-metadata.png', declaredType: 'image/png' }),
  outputSecond: (): MediaFile => ({ bytes: fixtureBytes('output-second.png'), filename: 'output-second.png', declaredType: 'image/png' }),
  image4096: (): MediaFile => ({ bytes: mstiFixtureBytes('image-4096.png'), filename: 'image-4096.png', declaredType: 'image/png' }),
  videoSmall: (): MediaFile => ({ bytes: mstiFixtureBytes('video-small.webm'), filename: 'video-small.webm', declaredType: 'video/webm' }),
  apiVideo: (): MediaFile => ({ bytes: apiVideoBytes(), filename: 'video-with-metadata.mp4', declaredType: 'video/mp4' }),
} as const

/** A test-backend output of `file`. */
export function backendOutput(file: MediaFile): { name: string; declaredType: string; bytes: Uint8Array } {
  return { name: `ComfyUI_${file.filename}`, declaredType: file.declaredType, bytes: file.bytes }
}

/** The two-output render of the store flows: `output-with-metadata.png` and `output-second.png`. */
export function twoImageOutputs(): { name: string; declaredType: string; bytes: Uint8Array }[] {
  return [backendOutput(FIXTURE_FILES.outputWithMetadata()), backendOutput(FIXTURE_FILES.outputSecond())]
}
