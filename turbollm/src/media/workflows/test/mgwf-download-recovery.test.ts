// A broken connection, a restart, a changed source file or a full disk costs no finished bytes (checks.md
// flow:mgwf-download-network-drop, flow:mgwf-download-restart, flow:mgwf-download-source-changed,
// flow:mgwf-download-disk-full; MGWF-C-025, MGWF-C-027 through MGWF-C-107 and refactor R1's failure codes and
// source-change restart in the download manager).
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { tmpDir } from '../../../test-support/tmp'
import { writeFileAtomicSync } from '../../../util/atomic-write'
import {
  acceptSet,
  bytesOnDisk,
  EDIT,
  MiB,
  modelHostFor,
  openEvents,
  partOf,
  rowsNamed,
  setEvents,
  sha256Of,
  T2I,
  TEXT_TO_VIDEO_SET,
  VIDEO,
  waitForFileState,
  waitForPartBytes,
  waitForSet,
  worldFor,
} from './test-support/dl-sets'
import { fixtureManifest, mgwfFixturePath, modelFiles } from './test-support/mgwf-spec'
import type { ModelHost } from './test-support/model-host'

const SLOW = 512 * 1024
const ONE_AT_A_TIME = { configure: (c: { downloadConcurrency: number }) => void (c.downloadConcurrency = 1) }

/** The request the daemon sent for `name` after the first `count` it had sent. */
function requestAfter(host: ModelHost, name: string, count: number) {
  const request = host.requestsFor(name)[count]
  assert.ok(request, `a request for ${name} follows`)
  return request
}

test('MGWF-C-025.1 cutting the connection mid-file ends it failed with the network reason, and Try again continues from the bytes received', async (t) => {
  const host = await modelHostFor(t)
  host.cutAfter(T2I.base.name, MiB)
  const w = await worldFor(t, { models: [EDIT.name] })
  const events = await openEvents(w)
  await acceptSet(w, 'text_to_image')

  const failed = await waitForFileState(events, 'text_to_image', T2I.base.name, 'failed')
  assert.equal(failed.failure, 'network', 'the network reason')
  const kept = bytesOnDisk(partOf(w, T2I.base))
  assert.ok(kept > 0, `the bytes received are kept (${kept})`)
  const sent = host.requestsFor(T2I.base.name).length

  assert.ok((await w.workflows.downloadAction('text_to_image', 'retry')).status < 300, 'Try again is accepted')
  await waitForFileState(events, 'text_to_image', T2I.base.name, 'verified')
  assert.equal(requestAfter(host, T2I.base.name, sent).range, `bytes=${kept}-`, 'Try again asks for the rest, not from 0')
  assert.equal(sha256Of(w.install.pathOf(T2I.base)), T2I.base.sha256, 'verified with the manifest checksum')
})

test('MGWF-C-025.2 after a daemon restart mid-download every unfinished file reads paused, nothing is requested until Resume, and Resume continues from its bytes', async (t) => {
  const host = await modelHostFor(t)
  host.throttle(VIDEO.t2v.name, SLOW)
  const first = await worldFor(t, { models: [T2I.base.name, EDIT.name], ...ONE_AT_A_TIME })
  await acceptSet(first, 'text_to_video')
  await waitForPartBytes(first, VIDEO.t2v, MiB)

  const w = await first.reboot()
  t.after(() => w.stop())
  const kept = bytesOnDisk(partOf(w, VIDEO.t2v))
  const sent = host.requestsFor(VIDEO.t2v.name).length
  for (const model of TEXT_TO_VIDEO_SET) {
    assert.deepEqual((await rowsNamed(w, model.name)).map((r) => r.status), ['paused'], `${model.name} comes back paused`)
  }
  assert.equal(host.requestsFor(VIDEO.t2v.name).length, sent, 'no request before Resume')

  const events = await openEvents(w)
  assert.ok((await w.workflows.downloadAction('text_to_video', 'resume')).status < 300, 'Resume is accepted')
  await waitForSet(events, 'text_to_video', 'done')
  assert.equal(requestAfter(host, VIDEO.t2v.name, sent).range, `bytes=${kept}-`, 'the interrupted file continues from its partial file')
  for (const model of TEXT_TO_VIDEO_SET) assert.equal(sha256Of(w.install.pathOf(model)), model.sha256, `${model.name} finishes with its checksum`)
})

/** A copy of manifest-v1.json whose text to image checkpoint names the `.v2` content's checksum. */
function manifestExpectingV2(): string {
  const manifest = fixtureManifest('manifest-v1.json')
  const v2 = sha256Of(join(modelFiles(), `${T2I.base.name}.v2`))
  for (const entry of manifest.defaults) for (const model of entry.models) if (model.name === T2I.base.name) model.sha256 = v2
  const path = join(tmpDir('tllm-mgwf-manifest-'), 'manifest-v2-checksum.json')
  writeFileAtomicSync(path, JSON.stringify(manifest))
  assert.notEqual(v2, T2I.base.sha256, `precondition: ${mgwfFixturePath('manifest-v1.json')} names the first content`)
  return path
}

test('MGWF-C-025.3 when the source reports another version on resume the file restarts from zero, finishes with the new checksum, and the set percent never goes down', async (t) => {
  const host = await modelHostFor(t)
  host.throttle(T2I.base.name, SLOW)
  const w = await worldFor(t, { manifest: manifestExpectingV2(), models: [EDIT.name] })
  const events = await openEvents(w)
  await acceptSet(w, 'text_to_image')
  await waitForPartBytes(w, T2I.base, MiB)
  assert.ok((await w.workflows.downloadAction('text_to_image', 'pause')).status < 300, 'pause is accepted')
  await waitForFileState(events, 'text_to_image', T2I.base.name, 'paused')
  const sent = host.requestsFor(T2I.base.name).length

  host.switchToV2(T2I.base.name)
  assert.ok((await w.workflows.downloadAction('text_to_image', 'resume')).status < 300, 'resume is accepted')
  await waitForFileState(events, 'text_to_image', T2I.base.name, 'verified')
  assert.notEqual(requestAfter(host, T2I.base.name, sent).ifRange, null, 'the resume carried If-Range with the old version')
  const newVersion = createHash('sha256').update(host.content(T2I.base.name)).digest('hex')
  assert.equal(sha256Of(w.install.pathOf(T2I.base)), newVersion, 'the final file is the new version, no old bytes kept')
  const percents = setEvents(events, 'text_to_image').map((e) => e.set.percent)
  assert.deepEqual(percents, [...percents].sort((a, b) => a - b), `the set percent never decreases (${percents.join(', ')})`)
})

interface FullVolume {
  /** Bytes of the partial file when its write failed. */
  failedAt(): number
  free(): void
}

/** Every `.part` write fails with ENOSPC once `room` bytes of partial files are on disk, until `free()` (as the
 *  download manager's own full-disk test does, downloads.http.test.ts). */
function volumeFillingAfter(t: TestContext, room: number): FullVolume {
  const partFds = new Set<number>()
  let left = room
  let written = 0
  const enospc = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC', errno: -28, syscall: 'write' })
  const realOpen = fs.open
  t.mock.method(fs, 'open', (path: string, ...rest: unknown[]) => {
    const callback = rest.pop() as (error: Error | null, fd: number) => void
    return (realOpen as (...a: unknown[]) => void)(path, ...rest, (error: Error | null, fd: number) => {
      if (!error && String(path).endsWith('.part')) partFds.add(fd)
      callback(error, fd)
    })
  })
  const guard = (fd: number, bytes: number, callback: (error: Error | null) => void): boolean => {
    if (!partFds.has(fd)) return false
    if (left <= 0) {
      setImmediate(() => callback(enospc()))
      return true
    }
    left -= bytes
    written += bytes
    return false
  }
  const realWrite = fs.write
  t.mock.method(fs, 'write', (fd: number, buffer: Buffer, ...rest: unknown[]) => {
    if (guard(fd, buffer.length, rest.at(-1) as (error: Error | null) => void)) return
    return (realWrite as (...a: unknown[]) => void)(fd, buffer, ...rest)
  })
  const realWritev = fs.writev
  t.mock.method(fs, 'writev', (fd: number, buffers: Buffer[], ...rest: unknown[]) => {
    if (guard(fd, buffers.reduce((n, b) => n + b.length, 0), rest.at(-1) as (error: Error | null) => void)) return
    return (realWritev as (...a: unknown[]) => void)(fd, buffers, ...rest)
  })
  return {
    failedAt: () => written,
    free: () => {
      left = Number.POSITIVE_INFINITY
    },
  }
}

test('MGWF-C-027.1 a write failing for lack of space ends the file failed with the disk reason and keeps its partial bytes', async (t) => {
  await modelHostFor(t)
  const volume = volumeFillingAfter(t, MiB)
  const w = await worldFor(t, { models: [T2I.base.name, EDIT.name], ...ONE_AT_A_TIME })
  const events = await openEvents(w)
  await acceptSet(w, 'text_to_video')

  const failed = await waitForFileState(events, 'text_to_video', VIDEO.t2v.name, 'failed')
  assert.equal(failed.failure, 'insufficient_disk', 'the disk reason')
  const kept = bytesOnDisk(partOf(w, VIDEO.t2v))
  assert.ok(kept > 0 && kept < VIDEO.t2v.bytes, `the partial file keeps the bytes written (${kept} of ${volume.failedAt()} sent to it)`)
})

test('MGWF-C-027.2 Try again after space is freed continues from the kept bytes and the set finishes with its checksums', async (t) => {
  const host = await modelHostFor(t)
  const volume = volumeFillingAfter(t, MiB)
  const w = await worldFor(t, { models: [T2I.base.name, EDIT.name], ...ONE_AT_A_TIME })
  const events = await openEvents(w)
  await acceptSet(w, 'text_to_video')
  await waitForFileState(events, 'text_to_video', VIDEO.t2v.name, 'failed')
  const kept = bytesOnDisk(partOf(w, VIDEO.t2v))
  const sent = host.requestsFor(VIDEO.t2v.name).length

  volume.free()
  assert.ok((await w.workflows.downloadAction('text_to_video', 'retry')).status < 300, 'Try again is accepted')
  await waitForSet(events, 'text_to_video', 'done')
  assert.equal(requestAfter(host, VIDEO.t2v.name, sent).range, `bytes=${kept}-`, 'Try again asks from the partial file size')
  for (const model of TEXT_TO_VIDEO_SET) assert.equal(sha256Of(w.install.pathOf(model)), model.sha256, `${model.name} finishes with its checksum`)
})
