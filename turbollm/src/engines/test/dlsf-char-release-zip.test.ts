// CHARACTERISATION · contract:dlsf-release-zip-rules (DLSF-C-041.1 to .5, DLSF-C-107). Today's rules for a release
// .zip the daemon extracts itself, pinned through the real release install (installReleaseAsset) with a fake GitHub
// serving each archive of vectors/dlsf_zip_verdict.json from disk. Linux only (DLSF-SF-3): elsewhere the system's
// archive tool extracts it. The extraction destination (build/.<slug>-<id>.stage/raw) is listed when the job probes
// the binary, before its own cleanup removes it, and fs-intercept records every write under the engines folder.
import assert from 'node:assert/strict'
import { sep } from 'node:path'
import { test } from 'node:test'
import { RELEASE_INSTALL_MARKER, ZIP_BUILD_MARKER, ZipError } from '../zip-reader'
import {
  caseArchive,
  type FileFacts,
  installReleaseArchive,
  LIBGGML_BYTES,
  LINUX_ONLY_SKIP,
  memberBytes,
  memberWrites,
  README_BYTES,
  type ReleaseOutcome,
  sha256,
  sortedNames,
  writesToMember,
} from './test-support/archive-rig'

const skip = LINUX_ONLY_SKIP
const EVERY_MEMBER = ['README.txt', 'bin/llama-server', 'lib/libggml.so']

function assertInstalled(outcome: ReleaseOutcome, caseId: string): Map<string, FileFacts> {
  assert.equal(outcome.error, undefined, `${caseId}: refused with ${String(outcome.error)}`)
  assert.equal(outcome.result?.found, true, `${caseId}: no server binary found`)
  assert.ok(outcome.extracted, `${caseId}: the install never reached its probe`)
  return outcome.extracted
}

/** No member of the archive was written anywhere under the engines folder. */
function assertNothingUnpacked(outcome: ReleaseOutcome, caseId: string): void {
  assert.deepEqual(memberWrites(outcome), [], `${caseId}: a member was written before the refusal`)
}

test('DLSF-C-041.1 characterisation: a release zip extracts every member with the archive\'s bytes', { skip }, async () => {
  const extracted = assertInstalled(await installReleaseArchive(caseArchive('zv-016')), 'zv-016')
  assert.deepEqual(sortedNames(extracted), EVERY_MEMBER)
  assert.equal(extracted.get('README.txt')?.sha256, sha256(README_BYTES))
  assert.equal(extracted.get('bin/llama-server')?.sha256, sha256(memberBytes('bin/llama-server', 0)))
  assert.equal(extracted.get('lib/libggml.so')?.sha256, sha256(LIBGGML_BYTES))
})

test('DLSF-C-041.2 characterisation: a member named ../outside is refused with bad_zip and nothing is written outside the destination', { skip }, async () => {
  const outcome = await installReleaseArchive(caseArchive('zv-017'))
  assert.ok(outcome.error instanceof ZipError, `zv-017: ${String(outcome.error)}`)
  assert.equal(outcome.error.code, 'bad_zip')
  assertNothingUnpacked(outcome, 'zv-017')
  assert.deepEqual(outcome.writes.filter((call) => call.path.endsWith(`${sep}outside`)), [])
})

test('DLSF-C-041.3 characterisation: a link member naming a library inside the archive is written as a copy of that library', { skip }, async () => {
  const extracted = assertInstalled(await installReleaseArchive(caseArchive('zv-018')), 'zv-018')
  assert.deepEqual(sortedNames(extracted), [...EVERY_MEMBER, 'lib/libggml.so.1'])
  assert.equal(extracted.get('lib/libggml.so.1')?.regular, true, 'the link is written as a regular file')
  assert.equal(extracted.get('lib/libggml.so.1')?.sha256, sha256(LIBGGML_BYTES))
})

test('DLSF-C-041.5 characterisation: a link member naming a path outside the archive is not written', { skip }, async () => {
  const outcome = await installReleaseArchive(caseArchive('zv-019'))
  assert.deepEqual(sortedNames(assertInstalled(outcome, 'zv-019')), EVERY_MEMBER)
  assert.deepEqual([...writesToMember(outcome, 'lib/libc.so'), ...writesToMember(outcome, 'lib/up.so')], [])
})

test('DLSF-C-041.4 characterisation: link copies count toward the total cap, so copies past it are refused before anything is unpacked', { skip }, async () => {
  const outcome = await installReleaseArchive(caseArchive('zv-020'))
  assert.ok(outcome.error instanceof ZipError, `zv-020: ${String(outcome.error)}`)
  assert.equal(outcome.error.code, 'zip_too_large')
  assertNothingUnpacked(outcome, 'zv-020')
})

test('DLSF-C-041 characterisation: the CRC check applies to a release zip', { skip }, async () => {
  const outcome = await installReleaseArchive(caseArchive('zv-022'))
  assert.ok(outcome.error instanceof ZipError, `zv-022: ${String(outcome.error)}`)
  assert.equal(outcome.error.code, 'zip_crc_mismatch')
})

for (const marker of [ZIP_BUILD_MARKER, RELEASE_INSTALL_MARKER]) {
  test(`DLSF-C-041 characterisation: a member named ${marker} is never written from a release zip`, { skip }, async () => {
    const outcome = await installReleaseArchive(caseArchive('zv-023', marker))
    assert.deepEqual(sortedNames(assertInstalled(outcome, 'zv-023')), EVERY_MEMBER)
    assert.deepEqual(writesToMember(outcome, marker), [])
  })
}
