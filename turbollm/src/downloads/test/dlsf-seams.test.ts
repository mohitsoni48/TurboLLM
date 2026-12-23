// New outcome (downloads-safety): the injected seams of the download manager (DLSF-C-103, inspect:dlsf-download-seams)
// as the contracts use them: two managers in one process with different HTTP sources and free spaces
// (contract:dlsf-disk-rule's two-manager step, DLSF-C-006.1), the nested module seam, the held rescan on the manual
// clock (DLSF-C-010.2), and the connect and stall timeouts on the manual clock (DLSF-C-101 (4), DLSF-C-011). Every
// test forces `seamed` mode: today the constructor takes no seams, so each fails.
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:net'
import type { AddressInfo } from 'node:net'
import { type TestContext, test } from 'node:test'
import * as downloads from '../downloads'
import { httpGet, type DownloadGet } from '../http-get'
import { tmpDir } from '../../test-support/tmp'
import { DownloadRig } from './test-support/download-harness'
import { fileBytes, SourceStub } from './test-support/source-stub'

const RAW = 'https://raw.dlsf.test/model.gguf'
const BODY = fileBytes(64 * 1024, 'seams')
const CONNECT_TIMEOUT_MS = 10_000
const STALL_TIMEOUT_MS = 300_000
const RESCAN_INTERVAL_MS = 15_000

function seamedRig(t: TestContext, options: ConstructorParameters<typeof DownloadRig>[1] = {}): DownloadRig {
  return new DownloadRig(t, { ...options, mode: 'seamed' })
}

test('DLSF-C-103 two managers in one process, each made with its own HTTP source, request only from their own', async (t) => {
  const first = seamedRig(t)
  const second = seamedRig(t)
  for (const rig of [first, second]) rig.source.serve({ url: RAW, bytes: BODY, etag: '"s"' })
  first.start()
  second.start()
  const [a] = await first.manager.enqueue({ url: RAW })
  const [b] = await second.manager.enqueue({ url: RAW })
  assert.equal((await first.waitSettled(a.id)).status, 'done', first.row(a.id).error ?? '')
  assert.equal((await second.waitSettled(b.id)).status, 'done', second.row(b.id).error ?? '')
  assert.equal(first.source.requests.length, 1)
  assert.equal(second.source.requests.length, 1)
})

test('DLSF-C-006.1 two managers in one process with supplied free spaces of 16 GB and 1000 bytes each decide by their own value (DLSF-C-103)', async (t) => {
  const roomy = seamedRig(t)
  const full = seamedRig(t)
  roomy.start()
  full.start()
  roomy.setFreeSpace(roomy.modelDir, 16_000_000_000)
  full.setFreeSpace(full.modelDir, 1000)
  roomy.source.serve({ url: RAW, bytes: BODY, etag: '"s"', holdAt: [1] })
  const [fits] = await roomy.manager.enqueue({ url: RAW, size: 10_000_000_000 })
  assert.equal(fits.status, 'downloading')
  await assert.rejects(full.manager.enqueue({ url: RAW, size: 10_000_000_000 }), (error: Error & { code?: string; params?: Record<string, number> }) => {
    assert.equal(error.code, 'insufficient_disk')
    assert.equal(error.params?.free, 1000)
    return true
  })
})

test('DLSF-C-103 replacing the remaining module seam returns what it replaced, so stopping a nested replacement restores the outer one', async (t) => {
  const setSeam = (downloads as { setDownloadGetForTests?: (get: DownloadGet) => unknown }).setDownloadGetForTests
  if (typeof setSeam !== 'function') {
    t.diagnostic('no process-wide seam remains: nothing to nest')
    return
  }
  const outer = new SourceStub()
  const inner = new SourceStub()
  outer.serve({ url: RAW, bytes: BODY, etag: '"o"' })
  inner.serve({ url: RAW, bytes: BODY, etag: '"i"' })
  const original = setSeam(outer.get)
  t.after(() => setSeam(original as DownloadGet))
  const replacedByInner = setSeam(inner.get)
  assert.equal(replacedByInner, outer.get, 'the inner replacement returned the outer source')
  setSeam(replacedByInner as DownloadGet)
  const root = tmpDir('dlsf-nested-')
  const config = () => ({ primaryModelDir: root, modelDirs: [root] })
  const store = { dir: () => root, snapshot: config, read: config } as unknown as ConstructorParameters<typeof downloads.DownloadManager>[0]
  const manager = new downloads.DownloadManager(store, () => undefined, () => ({}))
  t.after(() => manager.stop())
  const [row] = await manager.enqueue({ url: RAW })
  for (let waited = 0; outer.requests.length + inner.requests.length === 0 && waited < 2000; waited += 5) {
    await new Promise((wake) => setTimeout(wake, 5))
  }
  assert.ok(row)
  assert.equal(outer.requests.length, 1, 'the manager requested from the restored outer source')
  assert.equal(inner.requests.length, 0)
})

test('DLSF-C-010.2 a rescan held back while other files of the model are in flight runs on the manager clock once the interval is up (rs-003)', async (t) => {
  const shards = [1, 2].map((index) => ({ rfilename: `m-0000${index}-of-00002.gguf`, bytes: fileBytes(4096, `held-${index}`) }))
  const rig = seamedRig(t, { concurrency: 2, repos: { 'owner/held': shards } })
  for (const shard of shards) {
    rig.source.serve({ url: `https://huggingface.co/owner/held/resolve/main/${shard.rfilename}`, bytes: shard.bytes, etag: '"h"', holdAt: [1] })
  }
  rig.start()
  const rows = await rig.manager.enqueue({ repo: 'owner/held', rfilename: shards[0].rfilename })
  rig.source.release(rows[0].url, true)
  assert.equal((await rig.waitSettled(rows[0].id)).status, 'done')
  assert.equal(rig.rescans, 0, 'held back while the second shard downloads')
  await rig.clock.advance(RESCAN_INTERVAL_MS - 1)
  assert.equal(rig.rescans, 0)
  await rig.clock.advance(1)
  assert.equal(rig.rescans, 1, 'the held rescan ran when the manual clock reached the interval')
})

async function silentServer(t: TestContext, answerHeaders: boolean): Promise<number> {
  const server: Server = createServer((socket) => {
    if (answerHeaders) socket.write('HTTP/1.1 200 OK\r\ncontent-length: 1000\r\n\r\n')
  })
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
  t.after(() => {
    server.close()
  })
  return (server.address() as AddressInfo).port
}

/** The real HTTP client, connected to a loopback server instead of the address's host (plan 5.1 test option). Over
 *  https the server's silence leaves the TLS handshake, which the connect timeout covers, unfinished; over http the
 *  connection is made and the server's silence after its headers is a stall. */
function realClientTo(port: number, scheme: 'https' | 'http'): DownloadGet {
  return (url, init) => httpGet(url.replace('https://', `${scheme}://`), { ...init, connect: () => ({ host: '127.0.0.1', port }) } as Parameters<typeof httpGet>[1])
}

for (const variant of [
  { name: 'a host whose connection never completes', headers: false, limit: CONNECT_TIMEOUT_MS },
  { name: 'a host that sends headers and then stalls', headers: true, limit: STALL_TIMEOUT_MS },
]) {
  test(`DLSF-C-011.3 (DLSF-C-101) ${variant.name} fails the row when the manager clock reaches ${variant.limit} ms, and not a millisecond before`, async (t) => {
    const port = await silentServer(t, variant.headers)
    const rig = seamedRig(t, { get: realClientTo(port, variant.headers ? 'http' : 'https') })
    rig.start()
    const [row] = await rig.manager.enqueue({ url: 'https://raw.dlsf.test/slow.gguf' })
    const armed = await rig.waitFor(row.id, (r) => r.status !== 'downloading' || rig.clock.pendingTimers() > 0, 'a timer armed or the row ended')
    assert.equal(armed.status, 'downloading', `the row ended before any time passed: ${armed.error}`)
    await rig.clock.advance(variant.limit - 1)
    assert.equal(rig.row(row.id).status, 'downloading')
    await rig.clock.advance(1)
    const ended = await rig.waitSettled(row.id)
    assert.equal(ended.status, 'error')
  })
}
