// measure:dlsf-download-memory (DLSF-C-022.1 to .3): a model download's extra memory stays under
// value:dlsf.daemon.max_extra_memory_bytes whatever the file size: (1) the whole file with its SHA-256, (2) resumed
// from a half-size partial file after a restart (the prefix is hashed first), (3) with the partial file's writes
// slowed to a tenth of the network rate of (1). Three runs each. Not part of the default test glob (*.test.ts):
//   cd turbollm && DLSF_LARGE_DIR=<dir> npx tsx --test --test-timeout=0 src/downloads/test/dlsf-download-memory.measure.ts
// DLSF_LARGE_DIR holds `python3 -B tools/reference/dlsf_fixtures.py --large <dir>`'s files (written when missing).
// The method asks for the daemon release build on the desktop reference machine with a throttled volume for (3); this
// script is the same procedure on the in-process manager, the source on loopback serving model-1gib.gguf by range, the
// slow volume stood in for by fs-intercept delaying each write of the partial file. It prints one line per run.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { pipeline } from 'node:stream/promises'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { httpGet } from '../http-get'
import { CALL_KINDS } from '../../test/test-support/fs-intercept'
import { tmpDir } from '../../test-support/tmp'
import { DownloadRig, fileSha256 } from './test-support/download-harness'

const MAX_EXTRA_MEMORY_BYTES = 268_435_456
const SAMPLE_MS = 50
const RUNS = 3
const URL_OF_FILE = 'https://raw.dlsf.test/model-1gib.gguf'

function largeFile(): { path: string; sha256: string } {
  const dir = process.env.DLSF_LARGE_DIR ?? tmpDir('dlsf-large-')
  const path = join(dir, 'model-1gib.gguf')
  if (!existsSync(path)) execFileSync('python3', ['-B', join(repoRoot(), 'tools', 'reference', 'dlsf_fixtures.py'), '--large', dir], { stdio: 'inherit' })
  return { path, sha256: fileSha256(path) }
}

function repoRoot(): string {
  return join(import.meta.dirname, '..', '..', '..', '..')
}

/** Serves `path` on loopback with single byte ranges, as the source stub's origins do. */
async function serveFile(t: TestContext, path: string): Promise<number> {
  const size = statSync(path).size
  const server = createServer((request, response) => {
    const range = /^bytes=(\d+)-$/.exec(request.headers.range ?? '')
    const start = range ? Number(range[1]) : 0
    const headers: Record<string, string> = { etag: '"large"', 'content-length': String(size - start) }
    if (range) headers['content-range'] = `bytes ${start}-${size - 1}/${size}`
    response.writeHead(range ? 206 : 200, headers)
    pipeline(createReadStream(path, { start }), response).catch(() => {
      // The download was paused or stopped: its request closed the response, which is the measure's own doing.
    })
  })
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
  t.after(() => server.close())
  return (server.address() as AddressInfo).port
}

/** Samples resident memory every 50 ms while `operation` runs; extra memory is the peak minus the level before. */
async function extraMemoryOf(operation: () => Promise<unknown>): Promise<number> {
  globalThis.gc?.()
  const before = process.memoryUsage().rss
  let peak = before
  const timer = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), SAMPLE_MS)
  try {
    await operation()
  } finally {
    clearInterval(timer)
  }
  return Math.max(peak, process.memoryUsage().rss) - before
}

async function measureRig(t: TestContext, file: { path: string }): Promise<DownloadRig> {
  const port = await serveFile(t, file.path)
  const rig = new DownloadRig(t, { get: (url, init) => httpGet(url.replace('https://raw.dlsf.test', `http://127.0.0.1:${port}`), init) })
  rig.start()
  return rig
}

async function downloadWhole(rig: DownloadRig, sha256: string): Promise<{ dest: string; seconds: number }> {
  const started = Date.now()
  const [row] = await rig.manager.enqueue({ url: URL_OF_FILE, sha256 })
  const ended = await waitLong(rig, row.id)
  assert.equal(ended.status, 'done', `${ended.status}: ${ended.error}`)
  return { dest: ended.dest, seconds: (Date.now() - started) / 1000 }
}

async function waitLong(rig: DownloadRig, id: string) {
  for (;;) {
    const row = rig.row(id)
    if (row.status === 'done' || row.status === 'error' || row.status === 'cancelled') return row
    await new Promise((wake) => setTimeout(wake, 100))
  }
}

for (let run = 1; run <= RUNS; run++) {
  test(`DLSF-C-022.1 measure run ${run}: downloading a 1 GiB file with its SHA-256 keeps extra memory under 256 MiB`, async (t) => {
    const file = largeFile()
    const rig = await measureRig(t, file)
    let dest = ''
    const extra = await extraMemoryOf(async () => (dest = (await downloadWhole(rig, file.sha256)).dest))
    console.info(`[measure] DLSF-C-022.1 run ${run}: extra ${extra} bytes, sha256 ${fileSha256(dest)}`)
    assert.equal(fileSha256(dest), file.sha256)
    assert.ok(extra < MAX_EXTRA_MEMORY_BYTES, `extra memory ${extra} bytes`)
  })

  test(`DLSF-C-022.2 measure run ${run}: resuming it from a half-size partial file after a restart, prefix hashed, keeps extra memory under 256 MiB`, async (t) => {
    const file = largeFile()
    const rig = await measureRig(t, file)
    const half = Math.floor(statSync(file.path).size / 2)
    const [row] = await rig.manager.enqueue({ url: URL_OF_FILE, sha256: file.sha256 })
    for (;;) {
      if (rig.row(row.id).received >= half) break
      await new Promise((wake) => setTimeout(wake, 5))
    }
    rig.manager.pause(row.id)
    await rig.restart('stop')
    const extra = await extraMemoryOf(async () => {
      rig.manager.resume(row.id)
      assert.equal((await waitLong(rig, row.id)).status, 'done')
    })
    console.info(`[measure] DLSF-C-022.2 run ${run}: extra ${extra} bytes, sha256 ${fileSha256(row.dest)}`)
    assert.equal(fileSha256(row.dest), file.sha256)
    assert.ok(extra < MAX_EXTRA_MEMORY_BYTES, `extra memory ${extra} bytes`)
  })

  test(`DLSF-C-022.3 measure run ${run}: with writes slowed to a tenth of the network rate, extra memory stays under 256 MiB`, async (t) => {
    const file = largeFile()
    const rig = await measureRig(t, file)
    const { seconds } = await downloadWhole(rig, file.sha256)
    const networkRate = statSync(file.path).size / Math.max(seconds, 0.001)
    const chunkDelayMs = Math.ceil(((64 * 1024) / (networkRate / 10)) * 1000)
    const fresh = await measureRig(t, file)
    fresh.fs.rule({ path: 'model-1gib.gguf.part', methods: CALL_KINDS.write, delayMs: chunkDelayMs })
    let dest = ''
    const extra = await extraMemoryOf(async () => (dest = (await downloadWhole(fresh, file.sha256)).dest))
    console.info(`[measure] DLSF-C-022.3 run ${run}: write delay ${chunkDelayMs} ms per 64 KiB, extra ${extra} bytes`)
    assert.equal(fileSha256(dest), file.sha256)
    assert.ok(extra < MAX_EXTRA_MEMORY_BYTES, `extra memory ${extra} bytes`)
  })
}
