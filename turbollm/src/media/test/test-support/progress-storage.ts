// The storage probe of checks.md (Harness) for the G2b tests: the files under a daemon's data directory, its private
// media storage `<data>/media` and temporary files `<data>/media/.tmp` (plan section 4), searched by content; the
// size-limit files generated at test time; and the free disk space the 2 GiB runs need.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statfsSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

/** The swap record lives in the media folder (plan section 4) and is not a media file. */
const NOT_MEDIA = new Set(['swap-record.json'])
/** The workflows feature keeps its records (imported workflows, kept default copies, downloaded-model list) under
 *  `<data>/media/workflows/` (workflows plan section 4); they are records, not media, partial or temporary files. */
const WORKFLOW_RECORDS = 'workflows'
const FIXTURE_TOOL = fileURLToPath(new URL('../../../../../tools/reference/mgen_fixtures.py', import.meta.url))

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Every regular file under `dir`, recursively, as paths relative to `dir` (none when `dir` does not exist). */
export function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
}

/** Media files, partial outputs and temporary files in a daemon's private media storage. */
export function mediaStorageFiles(dataDir: string): string[] {
  return filesUnder(join(dataDir, 'media')).filter((path) => !NOT_MEDIA.has(path) && path.split(sep)[0] !== WORKFLOW_RECORDS)
}

/** The files under `dataDir` whose bytes contain any of `needles` (raw, or as base64 text). */
export function filesHolding(dataDir: string, needles: Uint8Array[]): string[] {
  const patterns = needles.flatMap((needle) => [Buffer.from(needle), Buffer.from(Buffer.from(needle).toString('base64'))])
  return filesUnder(dataDir).filter((path) => {
    const bytes = readFileSync(join(dataDir, path))
    return patterns.some((pattern) => bytes.includes(pattern))
  })
}

/** Resolves once a media, partial or temporary file exists in the daemon's media storage; fails at `deadlineMs`. */
export async function waitForPartialFile(dataDir: string, deadlineMs = 15_000): Promise<string[]> {
  const started = Date.now()
  for (;;) {
    const files = mediaStorageFiles(dataDir)
    if (files.length > 0) return files
    if (Date.now() - started > deadlineMs) throw new Error(`no partial or temporary file appeared under ${join(dataDir, 'media')} within ${deadlineMs} ms`)
    await delay(5)
  }
}

/** Free bytes on the file system holding `dir`. */
export function freeDiskBytes(dir: string): number {
  const stats = statfsSync(dir)
  return Number(stats.bavail) * Number(stats.bsize)
}

/** Writes `media-at-limit.mp4` and `media-over-limit.mp4` into `dir` with the spec's generator (sparse files). */
export function writeSizeLimitFiles(dir: string): { atLimit: string; overLimit: string } {
  const run = spawnSync('python3', ['-B', FIXTURE_TOOL, '--large', dir], { encoding: 'utf8', timeout: 120_000 })
  if (run.status !== 0) throw new Error(`mgen_fixtures.py --large failed (${run.status}): ${run.stderr}`)
  return { atLimit: join(dir, 'media-at-limit.mp4'), overLimit: join(dir, 'media-over-limit.mp4') }
}
