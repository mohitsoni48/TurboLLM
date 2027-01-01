// measure:dlsf-archive-memory (DLSF-C-042.1, DLSF-C-042.2, DLSF-C-042.4, DLSF-C-043.4, DLSF-C-107): the daemon's
// extra memory while it installs or extracts large engine archives stays under value:dlsf.daemon.max_extra_memory_bytes
// (256 MiB). The method asks for the release build on the Linux reference machine; this script is the same procedure
// on the daemon's own upload route and release install, each run in a fresh process (test-support/
// archive-memory-run.ts) whose resident memory is sampled every 50 ms. Upload bodies and the fake GitHub's asset
// stream from disk, so the harness itself holds no archive. Not part of the default test glob (*.test.ts); on Linux,
// with about 8 GiB free in the temp folder, run
//   cd turbollm && npx tsx --test --test-concurrency=1 src/engines/test/dlsf-archive-memory.measure.ts
// It prints one line per run (extra memory, the bytes checked or the files written) before judging the runs.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { LINUX_ONLY_SKIP, largeArchives, type MemoryScenario, measureInFreshProcess } from './test-support/archive-rig'

const MAX_EXTRA_MEMORY_BYTES = 268_435_456
const RUNS = 3
const MiB = 1024 * 1024
const options = { skip: LINUX_ONLY_SKIP, timeout: Number.POSITIVE_INFINITY }

function measureRuns(scenario: MemoryScenario, file: string, expected: string): void {
  const archive = join(largeArchives().dir, file)
  const runs = Array.from({ length: RUNS }, (_, index) => {
    const run = measureInFreshProcess(scenario, archive, expected)
    console.info(`[measure] ${file} run ${index + 1}: extra ${(run.extraBytes / MiB).toFixed(1)} MiB; ${run.detail}`)
    return run
  })
  for (const [index, run] of runs.entries()) {
    assert.equal(run.problem, undefined, `${file} run ${index + 1}: ${run.problem}`)
    assert.ok(run.extraBytes < MAX_EXTRA_MEMORY_BYTES, `${file} run ${index + 1}: extra ${run.extraBytes} bytes, bound ${MAX_EXTRA_MEMORY_BYTES}`)
  }
}

function memberSha256(file: string): string {
  const sha256 = largeArchives().report[file]?.member_sha256
  assert.ok(sha256, `dlsf_fixtures.py --large printed no member SHA-256 for ${file}`)
  return sha256
}

test('DLSF-C-042.1 measure: uploading and installing a 1.5 GiB engine zip keeps the daemon\'s extra memory under 256 MiB', options, () => {
  measureRuns('upload', 'engine-stored-1536mib.zip', '')
})

test('DLSF-C-042.2 measure: extracting a 1.5 GiB release zip with one stored member keeps the daemon\'s extra memory under 256 MiB', options, () => {
  measureRuns('release-blob', 'release-stored-1536mib.zip', memberSha256('release-stored-1536mib.zip'))
})

test('DLSF-C-042.4 measure: a 1.5 GiB deflated member unpacks with bytes equal to the original and extra memory under 256 MiB', options, () => {
  measureRuns('release-blob', 'release-deflated-1536mib.zip', memberSha256('release-deflated-1536mib.zip'))
})

test('DLSF-C-043.4 measure: extracting a release zip whose link declares 2 GiB of text keeps extra memory under 256 MiB and writes no file for it', options, () => {
  const written = largeArchives().report['release-link-2gib.zip']?.written
  assert.ok(written, 'dlsf_fixtures.py --large printed no written list for release-link-2gib.zip')
  measureRuns('release-names', 'release-link-2gib.zip', JSON.stringify([...written].sort()))
})
