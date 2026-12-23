// NEW OUTCOME · contract:dlsf-zip-link-cap (DLSF-C-043.1, .2, .3, .5, DLSF-C-107). A link member's text is read only
// up to value:dlsf.zip.max_link_bytes (4096); a link that declares or produces more is dropped as dangling and the
// rest of the archive installs. Release cases go through the real release install, upload cases through the real
// upload route; fs-intercept records every write under the engines folder. Today the 4106-byte padded link is still
// copied (zv-027, zv-028) and the link producing 5000 bytes refuses the whole archive (zv-029). Linux only.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ZIP_BUILD_MARKER } from '../zip-reader'
import {
  caseArchive,
  filesUnder,
  installReleaseArchive,
  LIBGGML_BYTES,
  LINUX_ONLY_SKIP,
  type ReleaseOutcome,
  sha256,
  sortedNames,
  uploadArchive,
  uploadWorld,
  writesIntoInstallTemp,
  writesToMember,
} from './test-support/archive-rig'

const skip = LINUX_ONLY_SKIP
const EVERY_MEMBER = ['README.txt', 'bin/llama-server', 'lib/libggml.so']
const LINK = 'lib/libggml.so.1'

function assertExtractedWithoutLink(outcome: ReleaseOutcome, caseId: string): void {
  assert.equal(outcome.error, undefined, `${caseId}: refused with ${String(outcome.error)}`)
  assert.equal(outcome.result?.found, true, `${caseId}: no server binary found`)
  assert.ok(outcome.extracted, `${caseId}: the install never reached its probe`)
  assert.deepEqual(sortedNames(outcome.extracted), EVERY_MEMBER, `${caseId}: extracted files`)
  assert.deepEqual(writesToMember(outcome, LINK), [], `${caseId}: a file was written for the link`)
}

/** Uploads a case as engine.zip and returns the install folder's files and the writes into its temporary folder. */
async function uploadInstalls(caseId: string) {
  const world = uploadWorld()
  const { value: answer, writes } = await writesIntoInstallTemp(world.enginesRoot, () => uploadArchive(world.app, caseArchive(caseId)))
  assert.equal(answer.status, 200, `${caseId}: ${JSON.stringify(answer)}`)
  assert.equal(answer.found, true)
  return { files: filesUnder(world.installDir), writes }
}

test('DLSF-C-043.1 a release link whose declared text is over the link cap is not written and every other member is', { skip }, async () => {
  assertExtractedWithoutLink(await installReleaseArchive(caseArchive('zv-027')), 'zv-027')
})

test('DLSF-C-043.2 an upload whose selected link declares text over the link cap installs without a file for it', { skip }, async () => {
  const { files, writes } = await uploadInstalls('zv-028')
  assert.deepEqual(sortedNames(files), ['libggml.so', 'llama-server', ZIP_BUILD_MARKER].sort())
  assert.deepEqual(writes.filter((call) => call.path.endsWith('libggml.so.1')), [], 'a file was written for the link')
})

test('DLSF-C-043.3 a link declaring short text whose deflated data produces more than the link cap is dropped and the archive is not refused', { skip }, async () => {
  assertExtractedWithoutLink(await installReleaseArchive(caseArchive('zv-029')), 'zv-029')
})

test('DLSF-C-043.5 a release link of exactly the link cap naming a library inside the archive is written as a copy of it', { skip }, async () => {
  const outcome = await installReleaseArchive(caseArchive('zv-030'))
  assert.equal(outcome.error, undefined, `zv-030: refused with ${String(outcome.error)}`)
  assert.ok(outcome.extracted, 'zv-030: the install never reached its probe')
  assert.deepEqual(sortedNames(outcome.extracted), [...EVERY_MEMBER, LINK])
  assert.equal(outcome.extracted.get(LINK)?.regular, true, 'the link is written as a regular file')
  assert.equal(outcome.extracted.get(LINK)?.sha256, sha256(LIBGGML_BYTES))
})

test('DLSF-C-043.5 an upload\'s selected link of exactly the link cap is written as a copy of the library it names', { skip }, async () => {
  const { files } = await uploadInstalls('zv-031')
  assert.deepEqual(sortedNames(files), ['libggml.so', 'libggml.so.1', 'llama-server', ZIP_BUILD_MARKER].sort())
  assert.equal(files.get('libggml.so.1')?.sha256, sha256(LIBGGML_BYTES))
})
