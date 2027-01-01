// NEW OUTCOME · contract:dlsf-zip-staging-cleanup (DLSF-C-042.3, DLSF-C-107). The engine zip upload is written to a
// staging file under the daemon's data folder as it arrives, and no staged archive remains after an upload that
// installs, one that is refused, or one whose request ended early. The staging probe lists the data folder and the
// process's temporary folder (TMPDIR pointed at a folder of this test). The first step proves staging exists at all:
// with the body held at half the archive, a file must have appeared under those folders; today the upload is held in
// memory, so it fails there, and the later snapshots cannot pass vacuously. Linux only (zv-014 is refused only there).
import assert from 'node:assert/strict'
import { statSync } from 'node:fs'
import { sep } from 'node:path'
import { type TestContext, test } from 'node:test'
import { armFsIntercept } from '../../test/test-support/fs-intercept'
import { tmpDir } from '../../test-support/tmp'
import {
  caseArchive,
  firstStagingCall,
  LINUX_ONLY_SKIP,
  stagingSnapshot,
  type UploadAnswer,
  uploadArchive,
  UploadPause,
  uploadWorld,
} from './test-support/archive-rig'

const STAGING_DEADLINE_MS = 10_000

/** Points TMPDIR, the system temporary folder, at a folder of this test, so the probe can list the daemon's temporary files. */
function ownTemporaryFolder(t: TestContext): string {
  const folder = tmpDir('dlsf-tmpdir-')
  const previous = process.env.TMPDIR
  process.env.TMPDIR = folder
  t.after(() => {
    if (previous === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = previous
  })
  return folder
}

async function outcomeOf(upload: Promise<UploadAnswer>): Promise<string> {
  return upload.then(
    (answer) => `answered ${answer.status} ${answer.code ?? ''}`,
    (error: Error) => `failed: ${error.message}`,
  )
}

test('DLSF-C-042.3 an upload is staged under the data folder as it arrives, and no staged archive remains after one that installs, one refused or one ended early', { skip: LINUX_ONLY_SKIP, timeout: 120_000 }, async (t) => {
  const world = uploadWorld()
  const roots = [world.dataDir, ownTemporaryFolder(t)]
  const installFiles = world.installDir + sep
  const before = stagingSnapshot(roots)
  const leftovers = (): string[] => [...stagingSnapshot(roots).keys()].filter((path) => !before.has(path) && !path.startsWith(installFiles))
  const isStaging = (path: string) => path.startsWith(world.dataDir + sep) && !path.startsWith(installFiles)

  const halfSent = caseArchive('zv-010')
  const pause = new UploadPause(Math.floor(statSync(halfSent).size / 2))
  const intercept = armFsIntercept()
  t.after(() => intercept.disarm())
  const paused = uploadArchive(world.app, halfSent, { pause })
  await pause.reached
  const stagingCalls = await firstStagingCall(intercept, isStaging, STAGING_DEADLINE_MS)
  const whilePaused = leftovers().filter(isStaging)
  pause.release()
  const pausedAnswer = await paused
  intercept.disarm()
  assert.ok(stagingCalls.length > 0, 'no file was opened or written under the data folder while the upload was half sent: the upload is held in memory, not staged')
  assert.ok(whilePaused.length > 0, 'no staged file under the data folder while the upload was half sent')
  assert.equal(pausedAnswer.status, 200, `the half-held upload: ${JSON.stringify(pausedAnswer)}`)

  const installed = await uploadArchive(world.app, caseArchive('zv-001'))
  assert.equal(installed.status, 200, `zv-001: ${JSON.stringify(installed)}`)
  assert.deepEqual(leftovers(), [], 'a staged file remains after the upload that installed')

  const refused = await uploadArchive(world.app, caseArchive('zv-014'))
  assert.equal(refused.code, 'zip_crc_mismatch', `zv-014: ${JSON.stringify(refused)}`)
  assert.deepEqual(leftovers(), [], 'a staged file remains after the refused upload')

  const aborted = await outcomeOf(uploadArchive(world.app, caseArchive('zv-001'), { abortAfterFileBytes: 200 }))
  assert.deepEqual(leftovers(), [], `a staged file remains after the upload that ended after 200 bytes (${aborted})`)
})
