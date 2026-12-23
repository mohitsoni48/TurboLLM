// New outcome (downloads-safety): contract:dlsf-unreadable-download-list (DLSF-C-023.1 to .5, DLSF-SB-1).
// Each case starts from a fresh data folder. On the baseline build ul-003 passes and the others fail
// (restore's empty catch, then the first list write replaces the file).
import assert from 'node:assert/strict'
import { chmodSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { CALL_KINDS } from '../../test/test-support/fs-intercept'
import { DownloadRig, judgeWarningLine, writeBytes } from './test-support/download-harness'
import { fileBytes } from './test-support/source-stub'

const MIB = 1024 * 1024
const BAD = Buffer.from('{"version": 1, "entries": [')
const NEW_URL = 'https://raw.dlsf.test/new.gguf'
const LIST_NAME = 'manifest.json'
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0

/** A rig whose download list file is `list` (or absent), with fs-intercept recording every call on its folder. */
function listRig(t: TestContext, list: Buffer | null, unreadable = false): DownloadRig {
  const rig = new DownloadRig(t)
  rig.source.serve({ url: NEW_URL, bytes: fileBytes(2 * MIB, 'new'), etag: '"new"', holdAt: [MIB] })
  const path = rig.manifestPath()
  if (list) writeBytes(path, list)
  if (unreadable) {
    chmodSync(path, 0o000)
    t.after(() => restorePermissions(dirname(path)))
  }
  rig.fs.rule({ path: (candidate) => candidate.startsWith(dirname(path)), methods: [...CALL_KINDS.rename, ...CALL_KINDS.open, ...CALL_KINDS.write] })
  return rig
}

function restorePermissions(folder: string): void {
  for (const name of readdirSync(folder)) chmodSync(join(folder, name), 0o644)
}

/** Files in the list's folder other than the list, its temporary file and provenance, with their bytes. */
function setAside(rig: DownloadRig): Map<string, Buffer> {
  const folder = dirname(rig.manifestPath())
  const out = new Map<string, Buffer>()
  for (const name of readdirSync(folder)) {
    if (name === LIST_NAME || name === `${LIST_NAME}.tmp` || name === 'provenance.json') continue
    out.set(name, readFileSync(join(folder, name)))
  }
  return out
}

/** The first rename whose source is the list happened before any open or write of the list or its temporary file. */
function assertSetAsideBeforeAnyListWrite(rig: DownloadRig): void {
  const list = rig.manifestPath()
  const calls = rig.fs.callsOn((path) => path === list || path === `${list}.tmp`)
  const setAsideAt = calls.find((call) => CALL_KINDS.rename.includes(call.method as never) && call.path === list && !call.failed)
  assert.ok(setAsideAt, 'the unreadable list was renamed in its folder')
  const firstWrite = calls.find(
    (call) =>
      (CALL_KINDS.open.includes(call.method as never) || CALL_KINDS.write.includes(call.method as never) || call.target === list) && call !== setAsideAt,
  )
  if (firstWrite) assert.ok(firstWrite.seq > setAsideAt.seq, `the list was written (${firstWrite.method}) before it was set aside`)
}

function assertListWarning(lines: string[], count: number): void {
  assert.equal(lines.length, count, `warnings: ${JSON.stringify(lines)}`)
  assert.match(lines[0], /download list/i)
  assert.match(lines[0], /could not be read|cannot be read|unreadable/i)
  for (const line of lines) assert.deepEqual(judgeWarningLine(line, null, [NEW_URL]), { valid: true, problems: [] }, line)
}

async function enqueueNewHeld(rig: DownloadRig) {
  const [row] = await rig.manager.enqueue({ url: NEW_URL, size: 2 * MIB })
  await rig.waitFor(row.id, (r) => r.received >= MIB, 'received 1 MiB')
  return row
}

test('DLSF-C-023.1 with a download list that does not parse, the daemon starts with no restored rows and one [downloads] warning saying the list could not be read (ul-001, wl-009)', (t) => {
  const rig = listRig(t, BAD)
  rig.start()
  assert.deepEqual(rig.manager.list(), [])
  assertListWarning(rig.downloadWarnings(), 1)
})

test('DLSF-C-023.1 an empty download list file is handled the same way (ul-001)', (t) => {
  const rig = listRig(t, Buffer.alloc(0))
  rig.start()
  assert.deepEqual(rig.manager.list(), [])
  assertListWarning(rig.downloadWarnings(), 1)
  assert.deepEqual([...setAside(rig).values()], [Buffer.alloc(0)])
})

test('DLSF-C-023.2 the unreadable list is kept byte for byte under a new name before any list write, and the list then holds the new row; a restart brings it back with no warning (ul-001)', async (t) => {
  const rig = listRig(t, BAD)
  rig.start()
  const atStart = setAside(rig)
  assert.deepEqual([...atStart.values()], [BAD], 'the folder already holds the unreadable bytes under another name at start')
  const row = await enqueueNewHeld(rig)
  assertSetAsideBeforeAnyListWrite(rig)
  assert.deepEqual([...setAside(rig).values()], [BAD])
  const list = JSON.parse(readFileSync(rig.manifestPath(), 'utf8')) as { entries: Array<{ id: string }> }
  assert.deepEqual(
    list.entries.map((entry) => entry.id),
    [row.id],
  )
  const before = rig.downloadWarnings().length
  await rig.restart('stop')
  assert.equal(rig.row(row.id).status, 'paused')
  assert.equal(rig.downloadWarnings().length, before, 'no warning after the restart')
})

test('DLSF-C-023.3 a download list whose read permission is removed restores no row, writes one warning, and is kept under a new name before any list write (ul-002)', { skip: isRoot ? 'blocked: run as a user other than the superuser, or the removed read permission does not hold' : false }, async (t) => {
  const valid = Buffer.from(
    JSON.stringify({
      version: 1,
      entries: [{ id: 'dl-old', name: 'old.gguf', repo: '', url: 'https://raw.dlsf.test/old.gguf', dest: '/nowhere/old.gguf', total: 10, createdAt: '2026-12-01T10:00:00.000Z' }],
    }),
  )
  const rig = listRig(t, valid, true)
  rig.start()
  assert.deepEqual(rig.manager.list(), [])
  assertListWarning(rig.downloadWarnings(), 1)
  await enqueueNewHeld(rig)
  assertSetAsideBeforeAnyListWrite(rig)
  restorePermissions(dirname(rig.manifestPath()))
  assert.deepEqual([...setAside(rig).values()], [valid])
})

test('DLSF-C-023.4 with no download list file the daemon starts with no warning and sets nothing aside (ul-003)', async (t) => {
  const rig = listRig(t, null)
  rig.start()
  assert.deepEqual(rig.manager.list(), [])
  await enqueueNewHeld(rig)
  assert.deepEqual(rig.downloadWarnings(), [])
  assert.deepEqual([...setAside(rig).keys()], [])
  assert.ok(existsSync(rig.manifestPath()))
})

for (const variant of [
  { id: 'ul-004', name: 'that does not parse', list: BAD, unreadable: false },
  { id: 'ul-005', name: 'whose read is refused', list: Buffer.from('{"version":1,"entries":[]}'), unreadable: true },
]) {
  test(`DLSF-C-023.5 an unusable list ${variant.name} that cannot be renamed is never written over, one more warning says so, and the new row ends done (${variant.id}, wl-010)`, { skip: variant.unreadable && isRoot ? 'blocked: run as a user other than the superuser' : false }, async (t) => {
    const rig = listRig(t, variant.list, variant.unreadable)
    rig.fs.rule({ path: rig.manifestPath(), methods: CALL_KINDS.rename, fail: 'EACCES' })
    rig.start()
    const row = await enqueueNewHeld(rig)
    rig.manager.pause(row.id)
    await rig.waitForStatus(row.id, 'paused')
    rig.source.release(NEW_URL, true)
    rig.manager.resume(row.id)
    const ended = await rig.waitSettled(row.id)
    assert.equal(ended.status, 'done', `${ended.status}: ${ended.error}`)
    if (variant.unreadable) restorePermissions(dirname(rig.manifestPath()))
    assert.deepEqual(readFileSync(rig.manifestPath()), variant.list, 'the list file is unchanged after every row change')
    const lines = rig.downloadWarnings()
    assertListWarning(lines, 2)
    assert.match(lines[1], /not being written|not written|will not be written/i)
  })
}
