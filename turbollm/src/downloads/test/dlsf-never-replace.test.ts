// New outcome (downloads-safety): contract:dlsf-never-replace (DLSF-C-020.1 to .5),
// contract:dlsf-never-replace-without-links (DLSF-C-020.6, .7) and contract:dlsf-finish-after-crash
// (DLSF-C-020.8). A file under the destination name is never replaced: the copied cases pass on the
// baseline build (its presence check), the raced ones fail there (presence check, then rename over it).
// The no-link volume is fs-intercept failing every hard-link call on the model folder with EPERM, ENOTSUP
// and ENOSYS in turn (checks.md Harness); the real FAT32 run belongs to the volume job. The child-process
// kill is a crash image taken between the two named calls (plan DLSF-SF-9).
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { CALL_KINDS, type FsMethod } from '../../test/test-support/fs-intercept'
import { DownloadRig, fileSha256, sha256, writeBytes } from './test-support/download-harness'
import { fileBytes } from './test-support/source-stub'

const MIB = 1024 * 1024
const DEST_EXISTS = 'A file with this name appeared in the folder while it downloaded; it was left as it is.'
const USER_COPY = fileBytes(1024, 'user-copy')
const SOURCE = fileBytes(2 * MIB, 'never-replace')
const REPOS = ['owner/repo', 'owner/repo2', 'owner/repo3']
const urlOf = (repo: string) => `https://huggingface.co/${repo}/resolve/main/model.gguf`
/** Every call that could take the destination name: a rename or link onto it, or an exclusive create of it. */
const NAME_TAKING: readonly FsMethod[] = [...CALL_KINDS.rename, ...CALL_KINDS.link, ...CALL_KINDS.copy]
const LINK_FAILURES = ['EPERM', 'EACCES', 'EISDIR', 'ENOTSUP', 'ENOSYS']

function neverReplaceRig(t: TestContext, holdAt?: number[]): DownloadRig {
  const rig = new DownloadRig(t, { repos: Object.fromEntries(REPOS.map((repo) => [repo, [{ rfilename: 'model.gguf', bytes: SOURCE }]])) })
  for (const repo of REPOS) rig.source.serve({ url: urlOf(repo), bytes: SOURCE, etag: '"n1"', ...(holdAt ? { holdAt } : {}) })
  rig.start()
  return rig
}

function destOf(rig: DownloadRig, repo: string): string {
  return join(rig.modelDir, repo, 'model.gguf')
}

/** Makes every hard-link call on the model folder fail with `errno`, as a FAT or exFAT volume answers. */
function withoutHardLinks(rig: DownloadRig, errno: string): void {
  rig.fs.rule({ path: (path) => path.startsWith(rig.modelDir), methods: CALL_KINDS.link, fail: errno })
}

/** Creates the user's file under `dest` right before the call that takes that name, after every presence check. */
function raceTheFinalName(rig: DownloadRig, dest: string): void {
  let created = false
  const create = (): void => {
    if (created) return
    created = true
    writeFileSync(dest, USER_COPY)
  }
  rig.fs.rule({ path: dest, onTarget: true, methods: NAME_TAKING, before: create })
  rig.fs.rule({ path: dest, methods: CALL_KINDS.open, before: create })
}

async function copiedCase(rig: DownloadRig, repo: string) {
  const [row] = await rig.manager.enqueue({ repo, rfilename: 'model.gguf' })
  await rig.waitFor(row.id, (r) => r.received >= MIB, 'received 1 MiB')
  copyFileSync(writeUserCopy(rig), row.dest)
  rig.source.release(urlOf(repo), true)
  return rig.waitSettled(row.id)
}

function writeUserCopy(rig: DownloadRig): string {
  const path = join(rig.root, 'user-copy.gguf')
  if (!existsSync(path)) writeBytes(path, USER_COPY)
  return path
}

function assertLeftAsItWas(rig: DownloadRig, row: { status: string; error: string | null; failure?: string | null; dest: string; id: string }, rescansBefore: number): void {
  assert.equal(row.status, 'error', `the row ended ${row.status}`)
  assert.equal(row.error, DEST_EXISTS)
  assert.equal(row.failure, 'other')
  assert.equal(fileSha256(row.dest), sha256(USER_COPY), "the user's file is left byte for byte")
  assert.equal(readFileSync(row.dest).length, USER_COPY.length)
  assert.equal(existsSync(`${row.dest}.part`), false, 'no partial file remains')
  assert.equal(
    rig.manager.provenance().some((entry) => entry.dest === row.dest),
    false,
    'not recorded in provenance',
  )
  assert.equal(rig.rescans, rescansBefore, 'no rescan requested for it')
}

test('DLSF-C-020.1 a file copied under the destination name while the row downloads is unchanged and the row reads dest_exists (te-009, te-010)', async (t) => {
  const rig = neverReplaceRig(t, [MIB])
  const ended = await copiedCase(rig, 'owner/repo')
  assertLeftAsItWas(rig, ended, 0)
})

test('DLSF-C-020.2 a file created under the destination name after every presence check and right before the final name is taken is unchanged, and the row ends dest_exists', async (t) => {
  const rig = neverReplaceRig(t)
  raceTheFinalName(rig, destOf(rig, 'owner/repo2'))
  const [row] = await rig.manager.enqueue({ repo: 'owner/repo2', rfilename: 'model.gguf' })
  const ended = await rig.waitSettled(row.id)
  assert.equal(existsSync(ended.dest) && fileSha256(ended.dest), sha256(USER_COPY), "the user's file was replaced by the download")
  assertLeftAsItWas(rig, ended, 0)
})

test('DLSF-C-020.3 rows ending dest_exists, copied and raced, leave no partial file', async (t) => {
  const rig = neverReplaceRig(t, [MIB])
  const copied = await copiedCase(rig, 'owner/repo')
  raceTheFinalName(rig, destOf(rig, 'owner/repo2'))
  rig.source.release(urlOf('owner/repo2'), true)
  const [raced] = await rig.manager.enqueue({ repo: 'owner/repo2', rfilename: 'model.gguf' })
  const racedEnded = await rig.waitSettled(raced.id)
  for (const row of [copied, racedEnded]) {
    assert.equal(row.status, 'error')
    assert.equal(existsSync(`${row.dest}.part`), false)
  }
})

test('DLSF-C-020.5 rows ending dest_exists add no provenance entry and trigger no rescan', async (t) => {
  const rig = neverReplaceRig(t, [MIB])
  const copied = await copiedCase(rig, 'owner/repo')
  raceTheFinalName(rig, destOf(rig, 'owner/repo2'))
  rig.source.release(urlOf('owner/repo2'), true)
  const [raced] = await rig.manager.enqueue({ repo: 'owner/repo2', rfilename: 'model.gguf' })
  const racedEnded = await rig.waitSettled(raced.id)
  assert.deepEqual(rig.manager.provenance(), [])
  assert.equal(rig.rescans, 0)
  assert.deepEqual([copied.status, racedEnded.status], ['error', 'error'])
})

test('DLSF-C-020.4 with no file in the way the row ends done, the file equals the source and no partial file remains (te-001)', async (t) => {
  const rig = neverReplaceRig(t)
  const [row] = await rig.manager.enqueue({ repo: 'owner/repo3', rfilename: 'model.gguf' })
  const ended = await rig.waitSettled(row.id)
  assert.equal(ended.status, 'done', `${ended.status}: ${ended.error}`)
  assert.equal(fileSha256(ended.dest), sha256(SOURCE))
  assert.equal(existsSync(`${ended.dest}.part`), false)
})

for (const errno of LINK_FAILURES) {
  test(`DLSF-C-020.6 where hard links fail with ${errno}, a row with nothing in the way ends done with the source bytes and no partial file (te-001)`, async (t) => {
    const rig = neverReplaceRig(t)
    withoutHardLinks(rig, errno)
    const [row] = await rig.manager.enqueue({ repo: 'owner/repo', rfilename: 'model.gguf' })
    const ended = await rig.waitSettled(row.id)
    assert.equal(ended.status, 'done', `${ended.status}: ${ended.error}`)
    assert.equal(fileSha256(ended.dest), sha256(SOURCE))
    assert.equal(existsSync(`${ended.dest}.part`), false)
  })

  test(`DLSF-C-020.7 where hard links fail with ${errno}, a file copied in before the finish is unchanged and the row ends dest_exists (te-009, te-010)`, async (t) => {
    const rig = neverReplaceRig(t, [MIB])
    withoutHardLinks(rig, errno)
    const ended = await copiedCase(rig, 'owner/repo2')
    assertLeftAsItWas(rig, ended, 0)
  })

  test(`DLSF-C-020.7 where hard links fail with ${errno}, a file created right before the call that takes the name is unchanged and the row ends dest_exists`, async (t) => {
    const rig = neverReplaceRig(t)
    withoutHardLinks(rig, errno)
    raceTheFinalName(rig, destOf(rig, 'owner/repo3'))
    const [row] = await rig.manager.enqueue({ repo: 'owner/repo3', rfilename: 'model.gguf' })
    const ended = await rig.waitSettled(row.id)
    assertLeftAsItWas(rig, ended, 0)
  })
}

/** Kills the daemon after the call that gives `dest` its name and before the partial file's name is removed. */
function killBetweenNameAndPartRemoval(rig: DownloadRig, dest: string): { reached: () => boolean; image: () => { restore(): void } } {
  let image: { restore(): void } | null = null
  rig.fs.rule({
    path: dest,
    onTarget: true,
    methods: CALL_KINDS.link,
    times: 1,
    after: () => {
      image = rig.crashImageNow()
      throw Object.assign(new Error('killed by the test (SIGKILL) after the link'), { code: 'EKILLED' })
    },
  })
  return {
    reached: () => image !== null,
    image: () => {
      if (!image) throw new Error('the kill window was never reached')
      return image
    },
  }
}

test('DLSF-C-020.8 a daemon killed after the final name is in place and before the partial file is removed brings the row back, and Resume ends done, not dest_exists', async (t) => {
  const rig = neverReplaceRig(t)
  const dest = destOf(rig, 'owner/repo')
  const kill = killBetweenNameAndPartRemoval(rig, dest)
  const [own] = await rig.manager.enqueue({ repo: 'owner/repo', rfilename: 'model.gguf' })
  await rig.waitSettled(own.id)
  assert.ok(kill.reached(), 'the window between taking the name and removing the partial file was reached (no link call on the baseline build)')
  await rig.restartFromImage(kill.image())
  assert.ok(existsSync(dest) && existsSync(`${dest}.part`), 'at the kill both names exist')
  const restored = rig.row(own.id)
  assert.equal(restored.status, 'paused')
  rig.manager.resume(own.id)
  const ended = await rig.waitSettled(own.id)
  assert.equal(ended.status, 'done', `${ended.status}: ${ended.error}`)
  assert.equal(fileSha256(dest), sha256(SOURCE))
  assert.equal(existsSync(`${dest}.part`), false)
})

test('DLSF-C-020.8 a destination replaced after the kill by another file with the same bytes is not taken for the download own: the row ends dest_exists and the copy is unchanged', async (t) => {
  const rig = neverReplaceRig(t)
  const dest = destOf(rig, 'owner/repo2')
  const kill = killBetweenNameAndPartRemoval(rig, dest)
  const [other] = await rig.manager.enqueue({ repo: 'owner/repo2', rfilename: 'model.gguf' })
  await rig.waitSettled(other.id)
  assert.ok(kill.reached(), 'the window between taking the name and removing the partial file was reached (no link call on the baseline build)')
  await rig.restartFromImage(kill.image())
  const sameBytes = readFileSync(dest)
  rmSync(dest)
  writeBytes(dest, sameBytes)
  const copy = statSync(dest).ino
  rig.manager.resume(other.id)
  const ended = await rig.waitSettled(other.id)
  assert.equal(ended.status, 'error', `${ended.status}: ${ended.error}`)
  assert.equal(ended.error, DEST_EXISTS)
  assert.equal(fileSha256(dest), sha256(SOURCE))
  assert.equal(statSync(dest).ino, copy, 'the copy under the destination name is the same file as before')
  assert.equal(existsSync(`${dest}.part`), false)
})
