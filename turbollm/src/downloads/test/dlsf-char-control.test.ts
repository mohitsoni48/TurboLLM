// Characterisation (downloads-safety): contract:dlsf-cancel-and-stop (DLSF-C-007.2 to .5),
// contract:dlsf-one-writer (DLSF-C-008.1 to .3) and contract:dlsf-queue-limits (DLSF-C-009.1 to .3).
// base: 731a03c0; runs in both harness modes.
import assert from 'node:assert/strict'
import { existsSync, statSync } from 'node:fs'
import { type TestContext, test } from 'node:test'
import type { DownloadRecord } from '../downloads'
import { CALL_KINDS } from '../../test/test-support/fs-intercept'
import { DownloadRig } from './test-support/download-harness'
import { fileBytes } from './test-support/source-stub'

const MIB = 1024 * 1024
const raw = (name: string) => `https://raw.dlsf.test/${name}`
const IN_PROGRESS = 'Another download is already writing this file.'

function rawRig(t: TestContext, names: string[], size = 2 * MIB, extra: Record<string, unknown> = {}): DownloadRig {
  const rig = new DownloadRig(t)
  for (const name of names) rig.source.serve({ url: raw(name), bytes: fileBytes(size, name), etag: `"${name}"`, holdAt: [MIB], ...extra })
  rig.start()
  return rig
}

async function enqueueRaw(rig: DownloadRig, name: string, size = 2 * MIB): Promise<DownloadRecord> {
  const [row] = await rig.manager.enqueue({ url: raw(name), size })
  return row
}

test('DLSF-C-007.2 cancelling a downloading row leaves it cancelled with no partial file', async (t) => {
  const rig = rawRig(t, ['a.gguf'])
  const a = await enqueueRaw(rig, 'a.gguf')
  await rig.waitFor(a.id, (row) => row.received >= MIB, 'received 1 MiB')
  rig.manager.cancel(a.id)
  await rig.manager.pauseAll()
  assert.equal(rig.row(a.id).status, 'cancelled')
  assert.equal(existsSync(`${a.dest}.part`), false)
})

test('DLSF-C-007.2 a cancel that lands before the transfer opened its partial file still leaves no partial file once the open finished', async (t) => {
  const rig = rawRig(t, ['b.gguf'])
  let opened = false
  rig.fs.rule({ path: 'b.gguf.part', methods: CALL_KINDS.open, delayMs: 300, after: () => (opened = true) })
  const b = await enqueueRaw(rig, 'b.gguf')
  await rig.waitFor(b.id, () => rig.fs.callsOn('b.gguf.part', CALL_KINDS.open).length > 0, 'the open of b.gguf.part started')
  assert.equal(opened, false, 'the cancel lands while the open is still delayed')
  rig.manager.cancel(b.id)
  await rig.waitFor(b.id, () => opened, 'the delayed open finished')
  await rig.manager.pauseAll()
  assert.equal(rig.row(b.id).status, 'cancelled')
  assert.equal(existsSync(`${b.dest}.part`), false)
})

test('DLSF-C-007.3 after stop() completes no transfer writes to the partial files it ended and their sizes never change', async (t) => {
  const rig = rawRig(t, ['c.gguf', 'd.gguf'])
  const c = await enqueueRaw(rig, 'c.gguf')
  const d = await enqueueRaw(rig, 'd.gguf')
  for (const row of [c, d]) await rig.waitFor(row.id, (r) => r.received >= MIB, 'received 1 MiB')
  const isPart = (path: string) => path.endsWith('c.gguf.part') || path.endsWith('d.gguf.part')
  rig.fs.rule({ path: isPart, methods: CALL_KINDS.write })
  await rig.manager.stop()
  const stoppedAt = rig.fs.calls.at(-1)?.seq ?? 0
  const sizes = [c, d].map((row) => statSync(`${row.dest}.part`).size)
  rig.source.release(raw('c.gguf'), true)
  rig.source.release(raw('d.gguf'), true)
  for (let sample = 0; sample < 10; sample++) {
    await new Promise((wake) => setTimeout(wake, 50))
    assert.deepEqual(
      [c, d].map((row) => statSync(`${row.dest}.part`).size),
      sizes,
    )
  }
  const writesAfter = rig.fs.callsOn(isPart, CALL_KINDS.write).filter((call) => call.seq > stoppedAt)
  assert.deepEqual(writesAfter, [], 'no write to either partial file after stop() returned')
})

test('DLSF-C-007.4 a cancelled row reports cancelled to the settled observer', async (t) => {
  const rig = rawRig(t, ['a.gguf'])
  const a = await enqueueRaw(rig, 'a.gguf')
  await rig.waitFor(a.id, (row) => row.received >= MIB, 'received 1 MiB')
  rig.manager.cancel(a.id)
  await rig.manager.pauseAll()
  assert.deepEqual(rig.settled, ['cancelled'])
})

test('DLSF-C-007.5 a failed row reports fail to the settled observer and a finished row ok', async (t) => {
  const rig = new DownloadRig(t)
  rig.source.serve({ url: raw('e.gguf'), bytes: fileBytes(1000, 'e'), etag: '"e"', status: 500 })
  rig.source.serve({ url: raw('f.gguf'), bytes: fileBytes(1000, 'f'), etag: '"f"' })
  rig.start()
  const e = await enqueueRaw(rig, 'e.gguf', 1000)
  assert.equal((await rig.waitSettled(e.id)).status, 'error')
  const f = await enqueueRaw(rig, 'f.gguf', 1000)
  assert.equal((await rig.waitSettled(f.id)).status, 'done')
  assert.deepEqual(rig.settled, ['fail', 'ok'])
})

test('DLSF-C-008.1 enqueuing a file a paused row holds creates no row and answers that row as held (ow-001, ow-003, ow-008)', async (t) => {
  const bytes = fileBytes(2 * MIB, 'held')
  const url = 'https://huggingface.co/owner/repo/resolve/main/model-Q4.gguf'
  const rig = new DownloadRig(t, { repos: { 'owner/repo': [{ rfilename: 'model-Q4.gguf', bytes }] } })
  rig.source.serve({ url, bytes, etag: '"a1"', holdAt: [MIB] })
  rig.start()
  const [p] = await rig.manager.enqueue({ repo: 'owner/repo', rfilename: 'model-Q4.gguf' })
  await rig.waitFor(p.id, (row) => row.received >= MIB, 'received 1 MiB')
  rig.manager.pause(p.id)
  const before = rig.manager.list().length
  const held: DownloadRecord[] = []
  const created = await rig.manager.enqueue({ repo: 'owner/repo', rfilename: 'model-Q4.gguf' }, held)
  assert.deepEqual(created, [])
  assert.deepEqual(
    held.map((row) => row.id),
    [p.id],
  )
  assert.equal(rig.manager.list().length, before)
})

test('DLSF-C-008.2 a raw address from another host saving the same file name is refused download_in_progress naming the file (ow-002)', async (t) => {
  const rig = rawRig(t, ['model.gguf'])
  const live = await enqueueRaw(rig, 'model.gguf')
  await rig.waitFor(live.id, (row) => row.received >= MIB, 'received 1 MiB')
  await assert.rejects(rig.manager.enqueue({ url: 'https://other.dlsf.test/model.gguf', size: 2 * MIB }), (error: Error & { code?: string }) => {
    assert.equal(error.code, 'download_in_progress')
    assert.equal(error.message, 'Another download is already saving model.gguf in this folder. Discard it in Downloads, or wait for it to finish.')
    return true
  })
})

test('DLSF-C-008.3 resuming a failed row while a new row downloads the same file is refused in_progress and the failed row stays failed (ow-004, ow-005)', async (t) => {
  const rig = new DownloadRig(t)
  const bytes = fileBytes(2 * MIB, 'f')
  rig.source.serve({ url: raw('f.gguf'), bytes, etag: '"f"', failRequests: 1, holdAt: [MIB] })
  rig.start()
  const failed = await enqueueRaw(rig, 'f.gguf')
  assert.equal((await rig.waitSettled(failed.id)).status, 'error')
  const fresh = await enqueueRaw(rig, 'f.gguf')
  assert.notEqual(fresh.id, failed.id)
  await rig.waitFor(fresh.id, (row) => row.received >= MIB, 'the new row downloads')
  assert.throws(() => rig.manager.resume(failed.id), (error: Error & { code?: string }) => {
    assert.equal(error.code, 'download_in_progress')
    assert.equal(error.message, IN_PROGRESS)
    return true
  })
  assert.equal(rig.row(failed.id).status, 'error')
})

test('DLSF-C-008.1 names that differ only in letter case are one file where the file system ignores case, and two where it does not (ow-006, ow-007)', async (t) => {
  const rig = rawRig(t, ['model.gguf', 'Model.gguf'])
  const live = await enqueueRaw(rig, 'model.gguf')
  await rig.waitFor(live.id, (row) => row.received >= MIB, 'received 1 MiB')
  const foldsCase = process.platform === 'darwin' || process.platform === 'win32'
  const other = rig.manager.enqueue({ url: raw('Model.gguf'), size: 2 * MIB })
  if (foldsCase) await assert.rejects(other, (error: Error & { code?: string }) => error.code === 'download_in_progress')
  else assert.equal((await other).length, 1)
})

test('DLSF-C-009.1 with concurrency 2 and five queued rows, no row change ever shows more than two downloading, and all five finish', async (t) => {
  const rig = new DownloadRig(t, { concurrency: 2 })
  const names = ['q1.gguf', 'q2.gguf', 'q3.gguf', 'q4.gguf', 'q5.gguf']
  for (const name of names) rig.source.serve({ url: raw(name), bytes: fileBytes(256 * 1024, name), etag: `"${name}"`, holdAt: [1024] })
  rig.start()
  let most = 0
  const sample = () => (most = Math.max(most, rig.manager.list().filter((row) => row.status === 'downloading').length))
  rig.manager.onRowsChanged = sample
  const rows = []
  for (const name of names) rows.push(await enqueueRaw(rig, name, 256 * 1024))
  sample()
  assert.equal(most, 2, 'two rows download while three wait')
  for (const name of names) rig.source.release(raw(name), true)
  for (const row of rows) {
    sample()
    assert.equal((await rig.waitSettled(row.id)).status, 'done')
  }
  assert.ok(most <= 2, `at most two downloading at once, saw ${most}`)
})

test('DLSF-C-009.2 with 201 finished rows, once a new row is created the oldest done row is gone and every failed row is still listed (ql-001 to ql-003)', async (t) => {
  const rig = new DownloadRig(t)
  const tiny = (name: string) => rig.source.serve({ url: raw(name), bytes: fileBytes(16, name), etag: `"${name}"` })
  rig.start()
  const finish = async (name: string) => {
    tiny(name)
    const row = await enqueueRaw(rig, name, 16)
    await rig.waitSettled(row.id)
    return row
  }
  const oldest = await finish('done-0.gguf')
  const failed: DownloadRecord[] = []
  for (const index of [1, 2, 3]) {
    rig.source.serve({ url: raw(`failed-${index}.gguf`), bytes: fileBytes(16, 'x'), etag: '"x"', status: 500 })
    const row = await enqueueRaw(rig, `failed-${index}.gguf`, 16)
    assert.equal((await rig.waitSettled(row.id)).status, 'error')
    failed.push(row)
  }
  for (let index = 1; index < 200; index++) await finish(`done-${index}.gguf`)
  assert.ok(rig.manager.list().some((row) => row.id === oldest.id), 'with 200 finished rows the oldest is still listed')
  await finish('one-more.gguf')
  rig.source.serve({ url: raw('next.gguf'), bytes: fileBytes(16, 'next'), etag: '"next"', holdAt: [1] })
  await enqueueRaw(rig, 'next.gguf', 16)
  const listed = new Set(rig.manager.list().map((row) => row.id))
  assert.equal(listed.has(oldest.id), false, 'the oldest done row is gone')
  for (const row of failed) assert.ok(listed.has(row.id), `failed row ${row.name} is still listed`)
  assert.equal(rig.manager.list().filter((row) => row.status === 'done').length, 200)
})

test('DLSF-C-009.3 a folder download listing 4097 files is refused invalid_request with no row, while 4096 are accepted (ql-004, ql-005)', async (t) => {
  const rig = new DownloadRig(t, { repos: {} })
  rig.source.serve({
    url: 'https://huggingface.co/owner/repo/resolve/main/folder/model.safetensors',
    bytes: fileBytes(16, 'folder'),
    etag: '"folder"',
    holdAt: [1],
  })
  rig.start()
  const folder = (count: number) => ({ files: Array.from({ length: count }, (_, index) => ({ path: `folder/f${index}.safetensors`, size: 16 })) })
  const input = { repo: 'owner/repo', rfilename: 'folder/model.safetensors', subdir: 'folder', size: 16 }
  await assert.rejects(rig.manager.enqueue({ ...input, folder: folder(4097) }), (error: Error & { code?: string }) => error.code === 'invalid_request')
  assert.equal(rig.manager.list().length, 0)
  assert.equal((await rig.manager.enqueue({ ...input, folder: folder(4096) })).length, 1)
})
