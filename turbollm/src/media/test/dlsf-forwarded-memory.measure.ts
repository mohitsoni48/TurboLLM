// measure:dlsf-forwarded-memory for DLSF-C-050.8 and DLSF-C-050.11 (DLSF-C-108): a `value:dlsf.measure.large_file_bytes`
// video on the media host H is downloaded three times through a download address on the forwarding device F, once
// resumed by Range from its middle. Reports F's extra memory per run, the saved file's SHA-256 and every file added to
// F's storage. Pass: every SHA-256 equals H's file, extra memory stays under `value:dlsf.daemon.max_extra_memory_bytes`
// in every run, and F's storage holds no file of the item's size or bytes.
//
// The method asks for F as the phone daemon on its reference device; this script is the same procedure in-process (H,
// F and the reading client share this process, so the extra memory it reports bounds F's from above). Not part of the
// default test glob (*.test.ts). Make the fixture, then run:
//   python3 -B tools/reference/mggl_fixtures.py --large <dir>
//   cd turbollm && DLSF_LARGE_VIDEO=<dir>/video-1gib.mp4 npx tsx --test --test-timeout=0 src/media/test/dlsf-forwarded-memory.measure.ts
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, openAsBlob, statSync } from 'node:fs'
import test from 'node:test'
import { registration } from '../gallery/test/test-support/gallery-world'
import { GalleryClient } from '../gallery/test/test-support/gallery-client'
import { chatWithMessages, type LinkPair } from './test-support/forward-pair'
import { filesUnder, newFiles } from './test-support/forward-storage'
import { bootForwardedTransferWorld } from './test-support/forwarded-transfer-world'

/** `value:dlsf.measure.large_file_bytes` */
const LARGE_FILE_BYTES = 1_073_741_824
/** `value:dlsf.daemon.max_extra_memory_bytes` */
const MAX_EXTRA_MEMORY_BYTES = 268_435_456
const SAMPLE_MS = 50
const RUN_DEADLINE_MS = 30 * 60_000

interface Run {
  sha256: string
  bytes: number
  extraMemory: number
}

test('DLSF-C-050.8 DLSF-C-050.11 measure: relaying a 1 GiB file keeps the forwarding device under its memory bound and leaves no copy on it', async (t) => {
  const video = largeVideoPath()
  // H's façade caps a request body at gateway.maxBodyMb (128 MB by default), below the item; the measure raises it.
  const world = await bootForwardedTransferWorld(t, { configureHost: (c) => Object.assign(c.gateway, { maxBodyMb: 4096 }) })
  // The link pair's LinkProxy reads a whole request body into one string to find its request key, which a 1 GiB
  // registration exceeds; the tap on F's link is pointed straight at H for this run.
  world.tap.interpose(world.pair.host.origin)
  const id = await registerFromDisk(world.pair, video)
  const hostSha = await fileSha256(video)
  const storageBefore = filesUnder(world.pair.forwarder.dataDir)
  const phone = GalleryClient.owner(world.pair.forwarder.origin)
  const address = async () => (await phone.address(id, { purpose: 'download', tz: 'UTC' })).body.url
  const runs: Run[] = []
  for (const transfer of [download, download, resumedDownload]) {
    const run = await measured(() => transfer(world.pair, address))
    console.info(`[measure] run ${runs.length + 1} (${transfer.name}): ${run.bytes} bytes, sha256 ${run.sha256}, extra memory ${run.extraMemory} bytes`)
    runs.push(run)
  }
  const added = newFiles(world.pair.forwarder.dataDir, storageBefore)
  console.info(`[measure] files added to F's storage: ${JSON.stringify(added)}`)
  for (const run of runs) assert.deepEqual({ sha256: run.sha256, bytes: run.bytes }, { sha256: hostSha, bytes: LARGE_FILE_BYTES }, 'the saved file is H’s file (DLSF-C-050.8)')
  for (const run of runs) assert.ok(run.extraMemory < MAX_EXTRA_MEMORY_BYTES, `extra memory ${run.extraMemory} under ${MAX_EXTRA_MEMORY_BYTES} (DLSF-C-050.8)`)
  const copies = filesUnder(world.pair.forwarder.dataDir).filter((f) => f.size === LARGE_FILE_BYTES || f.sha256 === hostSha)
  assert.deepEqual(copies, [], 'F’s storage holds no file of the item’s size or bytes (DLSF-C-050.11)')
})

function largeVideoPath(): string {
  const path = process.env.DLSF_LARGE_VIDEO ?? ''
  assert.ok(existsSync(path) && statSync(path).size === LARGE_FILE_BYTES, `DLSF_LARGE_VIDEO must name video-1gib.mp4 from tools/reference/mggl_fixtures.py --large (got "${path}")`)
  return path
}

/** Registers the file through F as a chat's import does, streamed from disk (never read whole into memory). */
async function registerFromDisk(pair: LinkPair, path: string): Promise<string> {
  const chat = chatWithMessages(pair.forwarder, ['import'])
  const form = new FormData()
  form.set('details', JSON.stringify(registration({ kind: 'chat', conversation: chat.conversation, message: chat.messages[0] })))
  form.set('file', await openAsBlob(path, { type: 'video/mp4' }), 'video-1gib.mp4')
  const res = await fetch(`${pair.forwarder.origin}/api/v1/media`, { method: 'POST', body: form, signal: AbortSignal.timeout(RUN_DEADLINE_MS) })
  const body = (await res.json()) as { id?: string }
  assert.ok(res.status < 300 && typeof body.id === 'string', `F's registration answered ${res.status} ${JSON.stringify(body).slice(0, 200)}`)
  return body.id
}

/** Runs `transfer` while sampling this process's resident memory every 50 ms; extra memory is the peak minus the
 *  level just before it started. */
async function measured(transfer: () => Promise<{ sha256: string; bytes: number }>): Promise<Run> {
  const before = process.memoryUsage.rss()
  let peak = before
  const sample = (): void => {
    peak = Math.max(peak, process.memoryUsage.rss())
    sampler = setTimeout(sample, SAMPLE_MS)
  }
  let sampler = setTimeout(sample, SAMPLE_MS)
  try {
    const result = await transfer()
    return { ...result, extraMemory: Math.max(peak, process.memoryUsage.rss()) - before }
  } finally {
    clearTimeout(sampler)
  }
}

async function download(pair: LinkPair, address: () => Promise<string>): Promise<{ sha256: string; bytes: number }> {
  const hash = createHash('sha256')
  const read = await readInto(pair, await address(), {}, hash, Number.POSITIVE_INFINITY)
  return { sha256: hash.digest('hex'), bytes: read.taken }
}

/** Reads the first half, stops, and resumes by Range from there on the same address. */
async function resumedDownload(pair: LinkPair, address: () => Promise<string>): Promise<{ sha256: string; bytes: number }> {
  const hash = createHash('sha256')
  const url = await address()
  const half = LARGE_FILE_BYTES / 2
  const first = await readInto(pair, url, {}, hash, half)
  const ifRange: Record<string, string> = first.etag ? { 'if-range': first.etag } : {}
  const rest = await readInto(pair, url, { range: `bytes=${first.taken}-`, ...ifRange }, hash, Number.POSITIVE_INFINITY, 206)
  return { sha256: hash.digest('hex'), bytes: first.taken + rest.taken }
}

/** Streams the body into `hash` up to `limit` bytes, never holding it whole; answers the bytes hashed and the ETag. */
async function readInto(pair: LinkPair, url: string, headers: Record<string, string>, hash: ReturnType<typeof createHash>, limit: number, status = 200): Promise<{ taken: number; etag: string | null }> {
  const controller = new AbortController()
  const res = await fetch(`${pair.forwarder.origin}${url}`, { headers, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(RUN_DEADLINE_MS)]) })
  assert.equal(res.status, status, `the transfer answered ${res.status}`)
  let taken = 0
  for await (const chunk of res.body ?? []) {
    const kept = chunk.subarray(0, Math.min(chunk.length, limit - taken))
    hash.update(kept)
    taken += kept.length
    if (taken >= limit) break
  }
  controller.abort()
  return { taken, etag: res.headers.get('etag') }
}

function fileSha256(path: string): Promise<string> {
  const hash = createHash('sha256')
  return new Promise((resolve, reject) => {
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject)
  })
}
