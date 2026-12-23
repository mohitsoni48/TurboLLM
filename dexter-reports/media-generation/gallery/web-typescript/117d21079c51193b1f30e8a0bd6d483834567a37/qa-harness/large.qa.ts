// QA harness (not a product test) for the deferred large-data halves of media-generation/gallery web-typescript:
// MGGL-C-020.5, MGGL-C-033.1, MGGL-C-033.2, MGGL-C-036.1, MGGL-C-036.2, MGGL-C-042.2 (lying and declared bombs),
// MGGL-C-042.8 (at-limit half) and MGGL-C-043.1. Copied from QA of 9dba783e; the MGGL-C-020.5 resume half rewritten
// for SF-61 (interrupted download resumed by Range and If-Range on the same address, and on a fresh address). It boots the in-process test daemon of the test author's support code
// (dev build under tsx, core stub) and streams every large body; nothing large is held in memory by the client.
// Inputs: QA_LARGE (dir written by mggl_fixtures.py --large and prep_large.py), QA_OUT (evidence JSON lines),
// QA_SAVE (scratch dir for saved archives, deleted after use).
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs, { createReadStream, createWriteStream, readdirSync, readFileSync, appendFileSync, statSync, rmSync, statfsSync } from 'node:fs'
import { request } from 'node:http'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { bootGalleryWorld, registration, type GalleryWorld } from '/Users/manish/Documents/TurboLLM/turbollm/src/media/gallery/test/test-support/gallery-world'
import { conversationIds, importTempFiles } from '/Users/manish/Documents/TurboLLM/turbollm/src/media/gallery/test/test-support/import-harness'
import { registerStreamed } from '/Users/manish/Documents/TurboLLM/turbollm/src/media/test/test-support/store-upload'
import { runOrphanSweep, storedFiles, tempFiles } from '/Users/manish/Documents/TurboLLM/turbollm/src/media/test/test-support/store-fixture'

const LARGE = process.env.QA_LARGE ?? ''
const OUT = process.env.QA_OUT ?? ''
const SAVE = process.env.QA_SAVE ?? ''
const ONLY = (process.env.QA_ONLY ?? '').split(',').filter(Boolean)
const EXPECTED = JSON.parse(readFileSync(join(LARGE, 'expected.json'), 'utf8'))
const MAX_MEMORY = 268_435_456
const IMPORT_MAX = 4_294_967_296
const MiB = 1024 * 1024

function record(criterion: string, data: Record<string, unknown>): void {
  appendFileSync(OUT, `${JSON.stringify({ criterion, at: new Date().toISOString(), ...data })}\n`)
}

function want(id: string): boolean {
  return ONLY.length === 0 || ONLY.includes(id)
}

// ---- probes -------------------------------------------------------------------------------------------------------

class MemoryProbe {
  private timer: NodeJS.Timeout | null = null
  base = 0
  peak = 0
  async start(): Promise<void> {
    const g = globalThis as { gc?: () => void }
    g.gc?.()
    await sleep(300)
    const samples: number[] = []
    for (let i = 0; i < 10; i++) {
      samples.push(process.memoryUsage.rss())
      await sleep(20)
    }
    samples.sort((a, b) => a - b)
    this.base = samples[5]
    this.peak = this.base
    this.timer = setInterval(() => {
      this.peak = Math.max(this.peak, process.memoryUsage.rss())
    }, 20)
  }
  stop(): number {
    if (this.timer) clearInterval(this.timer)
    this.peak = Math.max(this.peak, process.memoryUsage.rss())
    return this.peak - this.base
  }
}

/** Allocated bytes under `dir` (st_blocks), walked recursively. */
function allocated(dir: string): number {
  let sum = 0
  let names: fs.Dirent[] = []
  try {
    names = readdirSync(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const d of names) {
    const p = join(dir, d.name)
    try {
      if (d.isDirectory()) sum += allocated(p)
      else sum += statSync(p).blocks * 512
    } catch {
      /* removed while walking */
    }
  }
  return sum
}

class DiskProbe {
  private timer: NodeJS.Timeout | null = null
  freeBefore = 0
  freeMin = 0
  dataBefore = 0
  dataMax = 0
  constructor(private readonly dataDir: string) {}
  start(): void {
    this.freeBefore = free(this.dataDir)
    this.freeMin = this.freeBefore
    this.dataBefore = allocated(this.dataDir)
    this.dataMax = this.dataBefore
    this.timer = setInterval(() => {
      this.freeMin = Math.min(this.freeMin, free(this.dataDir))
      this.dataMax = Math.max(this.dataMax, allocated(this.dataDir))
    }, 250)
  }
  stop(): { free_before: number; free_min_during: number; free_drop: number; data_dir_before: number; data_dir_max: number; data_dir_growth: number } {
    if (this.timer) clearInterval(this.timer)
    return {
      free_before: this.freeBefore,
      free_min_during: this.freeMin,
      free_drop: this.freeBefore - this.freeMin,
      data_dir_before: this.dataBefore,
      data_dir_max: this.dataMax,
      data_dir_growth: this.dataMax - this.dataBefore,
    }
  }
}

function free(dir: string): number {
  const s = statfsSync(dir)
  return Number(s.bavail) * Number(s.bsize)
}

/** Records every createReadStream of a path under `dir`, with its time. */
function traceOpens(dir: string): { opens: { at: number; path: string }[]; restore: () => void } {
  const opens: { at: number; path: string }[] = []
  const original = fs.createReadStream
  ;(fs as { createReadStream: typeof fs.createReadStream }).createReadStream = ((path: fs.PathLike, options?: unknown) => {
    if (typeof path === 'string' && path.startsWith(dir)) opens.push({ at: performance.now(), path })
    return original(path, options as Parameters<typeof original>[1])
  }) as typeof fs.createReadStream
  syncBuiltinESMExports()
  return {
    opens,
    restore: () => {
      ;(fs as { createReadStream: typeof fs.createReadStream }).createReadStream = original
      syncBuiltinESMExports()
    },
  }
}

/** Counts bytes written through createWriteStream to paths under `dir`, by path. */
function traceWrites(dir: string): { written: Map<string, number>; restore: () => void } {
  const written = new Map<string, number>()
  const original = fs.createWriteStream
  ;(fs as { createWriteStream: typeof fs.createWriteStream }).createWriteStream = ((path: fs.PathLike, options?: unknown) => {
    const stream = original(path, options as Parameters<typeof original>[1])
    if (typeof path === 'string' && path.startsWith(dir)) {
      written.set(path, 0)
      const write = stream.write.bind(stream)
      stream.write = ((chunk: Uint8Array, ...rest: unknown[]) => {
        written.set(path, (written.get(path) ?? 0) + chunk.length)
        return (write as (...a: unknown[]) => boolean)(chunk, ...rest)
      }) as typeof stream.write
    }
    return stream
  }) as typeof fs.createWriteStream
  syncBuiltinESMExports()
  return {
    written,
    restore: () => {
      ;(fs as { createWriteStream: typeof fs.createWriteStream }).createWriteStream = original
      syncBuiltinESMExports()
    },
  }
}

// ---- helpers ------------------------------------------------------------------------------------------------------

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

async function hashResponse(res: Response, pace?: { everyBytes: number; ms: number }, onFirst?: () => void): Promise<{ sha256: string; bytes: number }> {
  assert.ok(res.body, 'a body')
  const hash = createHash('sha256')
  let bytes = 0
  let sincePause = 0
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    if (bytes === 0) onFirst?.()
    hash.update(chunk)
    bytes += chunk.length
    sincePause += chunk.length
    if (pace && sincePause >= pace.everyBytes) {
      sincePause = 0
      await sleep(pace.ms)
    }
  }
  return { sha256: hash.digest('hex'), bytes }
}

async function fileHash(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

async function register(w: GalleryWorld, conversationId: string, path: string, prompt: string): Promise<string> {
  const message = w.fixture.answer(conversationId)
  const answer = await registerStreamed(w.daemon.origin, path, 'video/mp4', registration({ kind: 'chat', ...message }, { mode: 'text_to_video', prompt }) as never)
  assert.ok(answer.status >= 200 && answer.status < 300, `registering ${path} answered ${answer.status} ${JSON.stringify(answer.body).slice(0, 300)}`)
  return answer.body.id as string
}

function abs(w: GalleryWorld, url: string): string {
  return new URL(url, w.daemon.origin).toString()
}

/** POSTs the file at `path` to the import route, streamed, and takes the answer as soon as the daemon gives it. */
function importStreamed(origin: string, path: string, contentType = 'application/zip'): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    let answered = false
    const req = request(`${origin}/api/v1/conversations/import`, {
      method: 'POST',
      headers: { 'content-type': contentType, 'content-length': String(statSync(path).size) },
      signal: AbortSignal.timeout(1_500_000),
    })
    req.once('error', (e) => (answered ? undefined : reject(e)))
    req.once('response', (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => {
        answered = true
        const text = Buffer.concat(chunks).toString('utf8')
        resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : {} })
        req.destroy()
      })
    })
    pipeline(createReadStream(path), req).catch((e: unknown) => {
      if (!answered) setTimeout(() => (answered ? undefined : reject(e)), 2000)
    })
  })
}

async function counts(w: GalleryWorld) {
  return { chats: conversationIds(w.daemon).sort(), listed: (await w.gallery.listedIds()).sort(), summary_count: (await w.daemon.client.summary()).body.total?.count }
}

async function mediaHash(w: GalleryWorld, id: string): Promise<string> {
  const res = await fetch(`${w.daemon.origin}/api/v1/media/${encodeURIComponent(id)}/file`)
  assert.equal(res.status, 200)
  return (await hashResponse(res)).sha256
}

// ---- checks -------------------------------------------------------------------------------------------------------

test('QA MGGL-C-020.5 measure:mggl-download-memory', { skip: !want('020.5') }, async (t) => {
  const w = await bootGalleryWorld(t, 'QA-MGGL-C-020.5')
  const chat = await w.chat('Fox studies')
  const id = await register(w, chat, join(LARGE, 'video-1gib.mp4'), 'qa 1 GiB')
  const source = EXPECTED['video-1gib.mp4']
  const runs: Record<string, unknown>[] = []
  for (let run = 1; run <= 3; run++) {
    const address = await w.gallery.address(id, { purpose: 'download', tz: 'UTC' })
    assert.equal(address.status, 200, JSON.stringify(address.body))
    const mem = new MemoryProbe()
    await mem.start()
    const res = await fetch(abs(w, address.body.url))
    const got = await hashResponse(res)
    const growth = mem.stop()
    runs.push({ run, status: res.status, bytes: got.bytes, sha256: got.sha256, hash_equal: got.sha256 === source, rss_growth: growth })
  }
  // Reuse of a fully delivered download address (single-use once the last byte is delivered, SF-61).
  {
    const address = await w.gallery.address(id, { purpose: 'download', tz: 'UTC' })
    const full = await fetch(abs(w, address.body.url))
    const got = await hashResponse(full)
    const again = await fetch(abs(w, address.body.url))
    const againBytes = (await again.arrayBuffer()).byteLength
    runs.push({ run: 'reuse-after-complete', status: full.status, bytes: got.bytes, hash_equal: got.sha256 === source, reuse_status: again.status, reuse_bytes: againBytes, rss_growth: 0, reuse_ok: again.status === 404 && againBytes === 0 })
  }
  // Resumed from the middle: a download started as a browser does (no Range) is dropped near the middle, then resumed
  // on the same address by Range with If-Range (the strong ETag of the first answer).
  const size = statSync(join(LARGE, 'video-1gib.mp4')).size
  const mid = Math.floor(size / 2)
  const hash = createHash('sha256')
  const mem = new MemoryProbe()
  await mem.start()
  const address = await w.gallery.address(id, { purpose: 'download', tz: 'UTC' })
  const first = await fetch(abs(w, address.body.url))
  const etag = first.headers.get('etag')
  const reader = (first.body as ReadableStream<Uint8Array>).getReader()
  let firstBytes = 0
  while (firstBytes < mid) {
    const next = await reader.read()
    if (next.done) break
    const need = Math.min(next.value.length, mid - firstBytes)
    hash.update(next.value.subarray(0, need))
    firstBytes += need
  }
  await reader.cancel()
  const second = await fetch(abs(w, address.body.url), { headers: { range: `bytes=${firstBytes}-`, ...(etag ? { 'if-range': etag } : {}) } })
  let resumedBytes = 0
  for await (const c of second.body as unknown as AsyncIterable<Uint8Array>) {
    hash.update(c)
    resumedBytes += c.length
  }
  const growth = mem.stop()
  const sha = hash.digest('hex')
  const after = await fetch(abs(w, address.body.url), { headers: { range: `bytes=${firstBytes}-` } })
  const afterBytes = (await after.arrayBuffer()).byteLength
  runs.push({ run: 'range-resume-same-address', first_status: first.status, etag, first_bytes: firstBytes, second_status: second.status, second_content_range: second.headers.get('content-range'), accept_ranges: second.headers.get('accept-ranges'), resumed_bytes: resumedBytes, combined_sha256: sha, hash_equal: sha === source && first.status === 200 && second.status === 206 && firstBytes + resumedBytes === size, rss_growth: growth, after_complete_status: after.status, after_complete_bytes: afterBytes })
  // Resumed on a fresh address by a plain Range (no If-Range), from the middle.
  {
    const h2 = createHash('sha256')
    const mem2 = new MemoryProbe()
    await mem2.start()
    const a1 = await w.gallery.address(id, { purpose: 'download', tz: 'UTC' })
    const p1 = await fetch(abs(w, a1.body.url), { headers: { range: `bytes=0-${mid - 1}` } })
    let b1 = 0
    for await (const c of p1.body as unknown as AsyncIterable<Uint8Array>) { h2.update(c); b1 += c.length }
    const a2 = await w.gallery.address(id, { purpose: 'download', tz: 'UTC' })
    const p2 = await fetch(abs(w, a2.body.url), { headers: { range: `bytes=${mid}-` } })
    let b2 = 0
    for await (const c of p2.body as unknown as AsyncIterable<Uint8Array>) { h2.update(c); b2 += c.length }
    const g2 = mem2.stop()
    const sha2 = h2.digest('hex')
    runs.push({ run: 'range-resume-fresh-address', first_status: p1.status, first_content_range: p1.headers.get('content-range'), first_bytes: b1, second_status: p2.status, second_content_range: p2.headers.get('content-range'), resumed_bytes: b2, combined_sha256: sha2, hash_equal: sha2 === source && p1.status === 206 && p2.status === 206, rss_growth: g2 })
  }
  const pass = runs.every((r) => r.hash_equal === true && (r.rss_growth as number) <= MAX_MEMORY)
  record('MGGL-C-020.5', { pass, source_sha256: source, limit: MAX_MEMORY, runs })
  assert.ok(pass, JSON.stringify(runs))
})

test('QA MGGL-C-033.1 MGGL-C-033.2 measure:mggl-export-streaming', { skip: !want('033') }, async (t) => {
  const w = await bootGalleryWorld(t, 'QA-MGGL-C-033')
  const chat = await w.chat('Trip ideas')
  const a = await register(w, chat, join(LARGE, 'video-1536mib-a.mp4'), 'qa a')
  const b = await register(w, chat, join(LARGE, 'video-1536mib-b.mp4'), 'qa b')
  const mediaRoot = join(w.daemon.dataDir, 'media')
  const runs: Record<string, unknown>[] = []
  for (let run = 1; run <= 3; run++) {
    const address = await w.gallery.exportAddress(chat, { include_media: true, tz: 'UTC' })
    assert.equal(address.status, 200, JSON.stringify(address.body))
    const idle = free(w.daemon.dataDir)
    await sleep(18_000)
    const idleDrift = idle - free(w.daemon.dataDir)
    const trace = traceOpens(mediaRoot)
    const writes = traceWrites('/')
    const mem = new MemoryProbe()
    await mem.start()
    const disk = new DiskProbe(w.daemon.dataDir)
    disk.start()
    const started = performance.now()
    let firstByte = 0
    const res = await fetch(abs(w, address.body.url))
    const got = await hashResponse(res, { everyBytes: MiB, ms: 10 }, () => {
      firstByte = performance.now()
    })
    const growth = mem.stop()
    const d = disk.stop()
    trace.restore()
    writes.restore()
    const opensOf = (id: string) => trace.opens.filter((o) => o.path.endsWith(id)).map((o) => o.at - started)
    const lastOpen = Math.max(...opensOf(a), ...opensOf(b))
    runs.push({
      run,
      status: res.status,
      archive_bytes: got.bytes,
      first_byte_ms: firstByte - started,
      open_a_ms: opensOf(a),
      open_b_ms: opensOf(b),
      last_media_open_ms: lastOpen,
      first_byte_before_last_open: firstByte - started < lastOpen,
      rss_growth: growth,
      ...d,
      idle_free_drift_18s_before: idleDrift,
      process_writes_during_export: Object.fromEntries(writes.written),
    })
  }
  // A fourth export saved to disk and inspected by the generator (`--inspect`), entries compared with the sources.
  const saved = join(SAVE, 'qa-033-export.turbollm-chat.zip')
  const address = await w.gallery.exportAddress(chat, { include_media: true, tz: 'UTC' })
  const res = await fetch(abs(w, address.body.url))
  await pipeline(Readable.fromWeb(res.body as never), createWriteStream(saved))
  const inspected = JSON.parse(execFileSync('python3', ['-B', '/Users/manish/Documents/TurboLLM/tools/reference/mggl_fixtures.py', '--inspect', saved], { encoding: 'utf8' }))
  rmSync(saved, { force: true })
  const want1536 = EXPECTED['video-1536mib']
  const entryHashes = JSON.stringify(inspected).match(/[0-9a-f]{64}/g) ?? []
  const both = entryHashes.filter((h) => h === want1536).length >= 2
  const pass331 = runs.every((r) => (r.rss_growth as number) <= MAX_MEMORY && (r.free_drop as number) <= MiB)
  const pass332 = runs.every((r) => r.first_byte_before_last_open === true)
  record('MGGL-C-033.1', { pass: pass331 && both, limit: MAX_MEMORY, free_tolerance: MiB, runs, inspect_both_entries_identical: both })
  record('MGGL-C-033.2', { pass: pass332 && both, runs: runs.map((r) => ({ run: r.run, first_byte_ms: r.first_byte_ms, open_a_ms: r.open_a_ms, open_b_ms: r.open_b_ms })), inspect_both_entries_identical: both })
  record('MGGL-C-033-inspect', { inspected })
  assert.ok(pass331 && pass332 && both, JSON.stringify(runs))
})

test('QA MGGL-C-036.1 flow:mggl-export-import-at-limit', { skip: !want('036.1') }, async (t) => {
  const w = await bootGalleryWorld(t, 'QA-MGGL-C-036.1')
  const chat = await w.chat('Chat V')
  await register(w, chat, join(LARGE, 'media-at-limit.mp4'), 'qa at limit')
  const plan = await w.gallery.exportPlan(chat)
  const address = await w.gallery.exportAddress(chat, { include_media: true, tz: 'UTC' })
  assert.equal(address.status, 200, `export address ${address.status} ${JSON.stringify(address.body)}`)
  const saved = join(SAVE, 'qa-036-export.turbollm-chat.zip')
  const res = await fetch(abs(w, address.body.url))
  await pipeline(Readable.fromWeb(res.body as never), createWriteStream(saved))
  const archiveBytes = statSync(saved).size
  const imported = await importStreamed(w.daemon.origin, saved)
  rmSync(saved, { force: true })
  const id = imported.body.id as string | undefined
  const items = id ? await w.gallery.listedIds({ chat: id }) : []
  const restored = items.length === 1 ? await mediaHash(w, items[0]) : null
  const pass = res.status === 200 && imported.status === 201 && imported.body.skipped === 0 && restored === EXPECTED['media-at-limit.mp4']
  record('MGGL-C-036.1', { pass, plan: plan.body, export_status: res.status, archive_bytes: archiveBytes, import_status: imported.status, import_body: imported.body, imported_items: items.length, restored_sha256: restored, source_sha256: EXPECTED['media-at-limit.mp4'] })
  assert.ok(pass)
})

test('QA MGGL-C-036.2 flow:mggl-export-limits (4.5 GiB chat)', { skip: !want('036.2') }, async (t) => {
  const w = await bootGalleryWorld(t, 'QA-MGGL-C-036.2')
  const chat = await w.chat('Chat L')
  for (const s of ['a', 'b', 'c']) await register(w, chat, join(LARGE, `video-1536mib-${s}.mp4`), `qa ${s}`)
  const plan = await w.gallery.exportPlan(chat)
  const address = await w.gallery.exportAddress(chat, { include_media: true, tz: 'UTC' })
  let transferStatus: number | null = null
  let transferBytes = 0
  if (address.status === 200 && address.body.url) {
    const res = await fetch(abs(w, address.body.url))
    transferStatus = res.status
    transferBytes = (await res.arrayBuffer()).byteLength
  }
  const textOnly = await w.gallery.exportAddress(chat, { include_media: false, tz: 'UTC' })
  let textStatus: number | null = null
  let textType: string | null = null
  if (textOnly.status === 200) {
    const r = await fetch(abs(w, textOnly.body.url))
    textStatus = r.status
    textType = r.headers.get('content-type')
    await r.arrayBuffer()
  }
  const pass = plan.body.decision === 'too_large' && address.status !== 200 && address.failure?.category === 'too_large' && transferStatus === null
  record('MGGL-C-036.2', { pass, plan: plan.body, with_media_address_status: address.status, with_media_address_body: address.body, transfer_status: transferStatus, transfer_bytes: transferBytes, text_only_status: textStatus, text_only_type: textType })
  assert.ok(pass, JSON.stringify({ plan: plan.body, address: address.body }))
})

for (const bomb of ['import-bomb-lying', 'import-bomb-declared']) {
  test(`QA MGGL-C-042.2 contract:mggl-import-bounds ${bomb}`, { skip: !want('042.2') }, async (t) => {
    const w = await bootGalleryWorld(t, `QA-MGGL-C-042.2-${bomb}`)
    const before = await counts(w)
    const storedBefore = storedFiles(w.daemon)
    const writes = traceWrites(join(w.daemon.dataDir, 'gallery'))
    const mem = new MemoryProbe()
    await mem.start()
    const disk = new DiskProbe(w.daemon.dataDir)
    disk.start()
    const answer = await importStreamed(w.daemon.origin, join(LARGE, `${bomb}.turbollm-chat.zip`))
    await sleep(500)
    const growth = mem.stop()
    const d = disk.stop()
    writes.restore()
    const after = await counts(w)
    const added = w.events.events.filter((e) => e.event === 'media.added').map((e) => e.data.id)
    const deleted = w.events.events.filter((e) => e.event === 'media.deleted').map((e) => e.data.id)
    const storedBeforeSweep = storedFiles(w.daemon)
    await runOrphanSweep(w.daemon, 0)
    const storedAfterSweep = storedFiles(w.daemon)
    const entryWrites = [...writes.written.entries()].filter(([p]) => /-\d+$/.test(p))
    const unpacked = entryWrites.reduce((sum, [, n]) => sum + n, 0)
    const temps = { imports: importTempFiles(w.daemon), media_tmp: tempFiles(w.daemon) }
    const category = (answer.body.error as { category?: string } | undefined)?.category
    const countsEqual = JSON.stringify(after) === JSON.stringify(before)
    const pass =
      answer.status === 413 && category === 'too_large' && countsEqual && added.every((id) => deleted.includes(id)) && JSON.stringify(storedAfterSweep) === JSON.stringify(storedBefore) && unpacked <= IMPORT_MAX && growth <= MAX_MEMORY && temps.imports.length === 0 && temps.media_tmp.length === 0
    record('MGGL-C-042.2', { pass, file: bomb, status: answer.status, body: answer.body, counts_equal: countsEqual, counts_before: before, counts_after: after, media_added: added, media_deleted: deleted, stored_before: storedBefore, stored_before_sweep: storedBeforeSweep, stored_after_sweep: storedAfterSweep, unpacked_entry_bytes_written: unpacked, entry_writes: Object.fromEntries(entryWrites), all_writes_under_gallery: Object.fromEntries(writes.written), rss_growth: growth, ...d, temps })
    assert.ok(pass)
  })
}

test('QA MGGL-C-042.8 contract:mggl-import-bounds at-limit and over-limit entries', { skip: !want('042.8') }, async (t) => {
  const w = await bootGalleryWorld(t, 'QA-MGGL-C-042.8')
  const at = await importStreamed(w.daemon.origin, join(LARGE, 'import-entry-at-limit.turbollm-chat.zip'))
  const atId = at.body.id as string | undefined
  const atItems = atId ? await w.gallery.listedIds({ chat: atId }) : []
  const atHash = atItems.length === 1 ? await mediaHash(w, atItems[0]) : null
  const over = await importStreamed(w.daemon.origin, join(LARGE, 'import-entry-over-limit.turbollm-chat.zip'))
  const overId = over.body.id as string | undefined
  const overItems = overId ? await w.gallery.listedIds({ chat: overId }) : []
  const expected = EXPECTED['import-entry-at-limit']['media/1.mp4']
  const pass = at.status === 201 && at.body.skipped === 0 && atHash === expected && over.status === 201 && over.body.skipped === 1 && overItems.length === 1
  record('MGGL-C-042.8', { pass, at_limit: { status: at.status, body: at.body, items: atItems.length, sha256: atHash, expected }, over_limit: { status: over.status, body: over.body, items: overItems.length }, temps: { imports: importTempFiles(w.daemon), media_tmp: tempFiles(w.daemon) } })
  assert.ok(pass)
})

test('QA MGGL-C-043.1 flow:mggl-import-all-or-nothing (refusal on the last entry)', { skip: !want('043.1') }, async (t) => {
  const w = await bootGalleryWorld(t, 'QA-MGGL-C-043.1')
  const before = await counts(w)
  const answer = await importStreamed(w.daemon.origin, join(LARGE, 'export-three-with-bomb-last.turbollm-chat.zip'))
  await sleep(1000)
  const after = await counts(w)
  const events = w.events.events.filter((e) => e.event === 'media.added' || e.event === 'media.deleted').map((e) => ({ event: e.event, id: e.data.id }))
  const added = events.filter((e) => e.event === 'media.added').map((e) => e.id)
  const eachDeletedAfter = added.every((id) => {
    const ai = events.findIndex((e) => e.event === 'media.added' && e.id === id)
    return events.findIndex((e, i) => i > ai && e.event === 'media.deleted' && e.id === id) > ai
  })
  const storedBeforeSweep = storedFiles(w.daemon)
  await runOrphanSweep(w.daemon, 0)
  const storedAfterSweep = storedFiles(w.daemon)
  const temps = { imports: importTempFiles(w.daemon), media_tmp: tempFiles(w.daemon) }
  const category = (answer.body.error as { category?: string } | undefined)?.category
  const pass = answer.status === 413 && category === 'too_large' && JSON.stringify(after) === JSON.stringify(before) && added.length >= 3 && eachDeletedAfter && storedAfterSweep.length === 0 && temps.imports.length === 0 && temps.media_tmp.length === 0
  record('MGGL-C-043.1', { pass, status: answer.status, body: answer.body, counts_before: before, counts_after: after, events, added_count: added.length, each_added_followed_by_deleted: eachDeletedAfter, stored_before_sweep: storedBeforeSweep, stored_after_sweep: storedAfterSweep, temps })
  assert.ok(pass)
})
