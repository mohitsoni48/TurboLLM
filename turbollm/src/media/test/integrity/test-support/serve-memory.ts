// The memory side of the serve checks (measure:mggl-download-memory for MGGL-C-020.5, measure:msti-serve-memory for
// MSTI-C-004.13): gallery's `video-1gib.mp4` written once per process by its generator, a daemon whose backend
// outputs it from disk, the memory probe (the daemon's resident memory every 100 ms; the daemon runs in this process,
// so the probe reads this process), and a client that reads 1 MiB every 5 ms and hashes the body as it arrives.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { generateApiKey } from '../../../../auth'
import type { ApiKey } from '../../../../config/config'
import { tmpDir } from '../../../../test-support/tmp'
import { ApiClient } from '../../../api/test/test-support/jobs-api'
import { bootMediaDaemon, type MediaDaemon } from '../../test-support/media-daemon'
import { DiskOutputBackend, hashFile } from '../../test-support/store-upload'
import { TestBackend } from '../../test-support/test-backend'

/** `value:mggl.export.max_memory_bytes` (256 MiB). */
export const MAX_MEMORY_GROWTH_BYTES = 268_435_456

const MIB = 1024 * 1024
const SAMPLE_MS = 100
const PACE_MS = 5
const READ_DEADLINE_MS = 900_000
const GENERATOR_DEADLINE_MS = 600_000
const TOOLS = fileURLToPath(new URL('../../../../../../tools/reference/', import.meta.url))
const WRITE_1GIB = ['import sys', 'from pathlib import Path', 'import mggl_fixtures as f', 'f.write_padded_video(Path(sys.argv[1]), 1024 * f.MiB)'].join('\n')

export interface LargeVideo {
  path: string
  sha256: string
}

const written = new Map<'video-1gib.mp4', LargeVideo>()

/** Gallery's `video-1gib.mp4` (an MP4 header padded with zero bytes to 1 GiB, sparse where the file system allows). */
export async function oneGibVideo(): Promise<LargeVideo> {
  const known = written.get('video-1gib.mp4')
  if (known) return known
  const path = join(tmpDir('msti-1gib-'), 'video-1gib.mp4')
  const run = spawnSync('python3', ['-B', '-c', WRITE_1GIB, path], { cwd: TOOLS, encoding: 'utf8', timeout: GENERATOR_DEADLINE_MS })
  assert.equal(run.status, 0, `tools/reference/mggl_fixtures.py could not write video-1gib.mp4: ${run.stderr}`)
  const video = { path, sha256: await hashFile(path) }
  written.set('video-1gib.mp4', video)
  return video
}

export interface LargeVideoDaemon {
  daemon: MediaDaemon
  backend: TestBackend
  /** An owner API key with no grant, as a loopback client, and its bearer header for a raw read. */
  ungranted: ApiClient
  ungrantedHeaders: Record<string, string>
}

/** A media daemon whose every backend output is `video` streamed from disk; stopped in teardown. */
export async function bootLargeVideoDaemon(t: TestContext, video: LargeVideo): Promise<LargeVideoDaemon> {
  const backend = new TestBackend()
  backend.sharesGpuWithChat = false
  const daemon = await bootMediaDaemon({ backends: { test: new DiskOutputBackend(backend, video.path, 'video/mp4') }, sharesGpu: false })
  t.after(() => daemon.stop())
  const { full, hash, prefix } = generateApiKey()
  const key: ApiKey = { id: randomUUID(), name: 'tool key', hash, prefix, createdAt: new Date().toISOString(), lastUsedAt: null }
  daemon.deps.store.update((config) => {
    config.apiKeys.push(key)
  })
  return { daemon, backend, ungranted: ApiClient.loopback(daemon.origin, full), ungrantedHeaders: { authorization: `Bearer ${full}` } }
}

export interface PacedRead {
  status: number
  bytes: number
  sha256: string
  /** The probe's peak resident memory minus its level just before the read began. */
  growth: number
}

/** GETs `url` with `headers` while the memory probe samples, reading 1 MiB every 5 ms and hashing as it goes. */
export async function pacedRead(url: string, headers: Record<string, string> = {}): Promise<PacedRead> {
  const probe = new MemoryProbe()
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(READ_DEADLINE_MS) })
    const hash = createHash('sha256')
    let bytes = 0
    let sinceLastPause = 0
    if (res.body) {
      for await (const chunk of res.body) {
        hash.update(chunk)
        bytes += chunk.byteLength
        sinceLastPause += chunk.byteLength
        if (sinceLastPause >= MIB) {
          sinceLastPause = 0
          await delay(PACE_MS)
        }
      }
    }
    return { status: res.status, bytes, sha256: hash.digest('hex'), growth: probe.growth() }
  } finally {
    probe.stop()
  }
}

/** The memory probe: resident memory sampled every 100 ms from construction until `stop`. */
class MemoryProbe {
  private readonly baseline = process.memoryUsage().rss
  private peak = this.baseline
  private readonly timer = setInterval(() => this.sample(), SAMPLE_MS)

  growth(): number {
    this.sample()
    return this.peak - this.baseline
  }

  stop(): void {
    clearInterval(this.timer)
  }

  private sample(): void {
    this.peak = Math.max(this.peak, process.memoryUsage().rss)
  }
}

/** SHA-256 of the stored file from byte `start` to its end, streamed. */
export async function sha256From(video: LargeVideo, start: number): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(video.path, { start })) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/** Fails unless the read answered `status` with the stored file's hash and grew memory by at most the budget. */
export function assertLeanRead(read: PacedRead, expected: { status: number; sha256: string }, what: string): void {
  console.info(`[measure] ${what}: status ${read.status}, ${read.bytes} bytes, peak growth ${(read.growth / MIB).toFixed(1)} MiB`)
  assert.equal(read.status, expected.status, `${what}: status`)
  assert.equal(read.sha256, expected.sha256, `${what}: the body’s SHA-256 equals the stored file’s`)
  assert.ok(read.growth <= MAX_MEMORY_GROWTH_BYTES, `${what}: peak memory growth ${read.growth} bytes is over ${MAX_MEMORY_GROWTH_BYTES}`)
}
