// CHARACTERISATION · contract:dlsf-zip-upload-rules (DLSF-C-040.1 to .11, DLSF-C-107). Today's engine zip upload
// rules, pinned through the real POST /api/v1/engines/zip route with archives from vectors/dlsf_zip_verdict.json.
// Linux only (DLSF-SF-3): the cases follow the Linux selection (bin/ plus .so files anywhere). Each test starts from
// a working install of zv-001 named like the uploads, and after every refusal the engines folder holds nothing new
// and that install still starts.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { RELEASE_INSTALL_MARKER, ZIP_BUILD_MARKER } from '../zip-reader'
import {
  assertWorkingInstallStarts,
  caseArchive,
  ENGINE_VERSION,
  filesUnder,
  installWorking,
  LIBGGML_BYTES,
  LINUX_ONLY_SKIP,
  memberBytes,
  sha256,
  sortedNames,
  uploadArchive,
  type UploadAnswer,
  uploadWorld,
  type UploadWorld,
  writesIntoInstallTemp,
} from './test-support/archive-rig'

const skip = LINUX_ONLY_SKIP
const INSTALLED = ['libggml.so', 'llama-server', ZIP_BUILD_MARKER].sort()

async function workingWorld(): Promise<UploadWorld> {
  const world = uploadWorld()
  await installWorking(world)
  return world
}

/** Uploads a case that must be refused and checks the engines folder is as it was and the working install starts. */
async function assertRefused(world: UploadWorld, caseId: string, status: number, code: string): Promise<UploadAnswer> {
  const before = filesUnder(world.enginesRoot)
  const answer = await uploadArchive(world.app, caseArchive(caseId))
  assert.equal(answer.status, status, `${caseId}: ${JSON.stringify(answer)}`)
  assert.equal(answer.code, code, `${caseId}: ${JSON.stringify(answer)}`)
  assert.deepEqual(filesUnder(world.enginesRoot), before, `${caseId}: the engines folder changed`)
  await assertWorkingInstallStarts(world)
  return answer
}

/** Uploads a case that must install and checks the install folder holds exactly the case's files plus the marker. */
async function assertInstalls(world: UploadWorld, caseId: string, installMarker?: string): Promise<UploadAnswer> {
  const answer = await uploadArchive(world.app, caseArchive(caseId, installMarker))
  assert.equal(answer.status, 200, `${caseId}: ${JSON.stringify(answer)}`)
  assert.equal(answer.found, true)
  assert.equal(answer.binPath, join(world.installDir, 'llama-server'))
  assert.equal(answer.version, ENGINE_VERSION)
  const files = filesUnder(world.installDir)
  assert.deepEqual(sortedNames(files), INSTALLED, `${caseId}: installed files`)
  assert.equal(files.get('llama-server')?.sha256, sha256(memberBytes('bin/llama-server', 0)))
  assert.equal(files.get('libggml.so')?.sha256, sha256(LIBGGML_BYTES))
  return answer
}

test('DLSF-C-040.1 characterisation: a valid engine zip, stored and deflated members mixed, installs with its files and probe result', { skip }, async () => {
  const world = uploadWorld()
  await assertInstalls(world, 'zv-001')
  await assertWorkingInstallStarts(world)
})

test('DLSF-C-040.2 characterisation: the same engine zip with Zip64 records installs the same files', { skip }, async () => {
  const world = uploadWorld()
  const plain = await assertInstalls(world, 'zv-001')
  const plainFiles = filesUnder(world.installDir)
  plainFiles.delete(ZIP_BUILD_MARKER)
  const zip64 = await assertInstalls(world, 'zv-002')
  const zip64Files = filesUnder(world.installDir)
  zip64Files.delete(ZIP_BUILD_MARKER)
  assert.deepEqual(zip64Files, plainFiles)
  assert.equal(zip64.version, plain.version)
})

test('DLSF-C-040.3 characterisation: an upload over the cap answers 413 zip_too_large and one of exactly the cap is not refused for its size', { skip, timeout: 900_000 }, async () => {
  const world = await workingWorld()
  const refused = await assertRefused(world, 'zv-003', 413, 'zip_too_large')
  assert.equal(refused.message, 'Engine zips are capped at 2 GiB.')
  await assertInstalls(world, 'zv-004')
})

test('DLSF-C-040.4 characterisation: a member over the per-member cap, or members over the total cap, answer 413 before any member is unpacked', { skip }, async () => {
  const world = await workingWorld()
  for (const caseId of ['zv-005', 'zv-007']) {
    const { writes } = await writesIntoInstallTemp(world.enginesRoot, () => assertRefused(world, caseId, 413, 'zip_too_large'))
    assert.deepEqual(writes, [], `${caseId}: a member was written before the refusal`)
  }
})

test('DLSF-C-040.5 characterisation: a member that expands past its declared size answers 413 zip_too_large and leaves no install folder', { skip }, async () => {
  const world = await workingWorld()
  await assertRefused(world, 'zv-008', 413, 'zip_too_large')
})

test('DLSF-C-040.6 characterisation: more than the entry cap, or a malformed zip, answers 400 bad_zip; exactly the cap installs', { skip }, async () => {
  const world = await workingWorld()
  await assertRefused(world, 'zv-009', 400, 'bad_zip')
  await assertRefused(world, 'zv-011', 400, 'bad_zip')
  await assertInstalls(world, 'zv-010')
})

test('DLSF-C-040.7 characterisation: an encrypted member answers 400 encrypted_zip', { skip }, async () => {
  await assertRefused(await workingWorld(), 'zv-012', 400, 'encrypted_zip')
})

test('DLSF-C-040.8 characterisation: a member compressed by another method answers 400 unsupported_compression', { skip }, async () => {
  await assertRefused(await workingWorld(), 'zv-013', 400, 'unsupported_compression')
})

test('DLSF-C-040.9 characterisation: a member with a wrong CRC-32 answers 400 zip_crc_mismatch and the working install still starts', { skip }, async () => {
  await assertRefused(await workingWorld(), 'zv-014', 400, 'zip_crc_mismatch')
})

for (const marker of [ZIP_BUILD_MARKER, RELEASE_INSTALL_MARKER]) {
  test(`DLSF-C-040.10 characterisation: a member named ${marker} is never written from the archive`, { skip }, async () => {
    const world = uploadWorld()
    await assertInstalls(world, 'zv-015', marker)
    const content = readFileSync(join(world.installDir, ZIP_BUILD_MARKER), 'utf8')
    assert.match(content, /^engine\.zip\n\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\n$/, 'the marker holds the daemon\'s own content')
  })
}

test('DLSF-C-040.11 characterisation: a stored member holding more or fewer bytes than it declares answers 400 bad_zip, not 413, and leaves no install folder', { skip }, async () => {
  const world = await workingWorld()
  await assertRefused(world, 'zv-024', 400, 'bad_zip')
  await assertRefused(world, 'zv-025', 400, 'bad_zip')
})

test('DLSF-C-040 characterisation: a deflated member producing fewer bytes than it declares answers 400 bad_zip', { skip }, async () => {
  await assertRefused(await workingWorld(), 'zv-026', 400, 'bad_zip')
})
