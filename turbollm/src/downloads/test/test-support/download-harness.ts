// Download harness (downloads-safety): makes the daemon's DownloadManager over a fresh model folder
// and data folder, with its HTTP source (the source stub), its free-space reading (a value per
// folder), its clock and timer source (a manual clock) and a recording library rescan, settled
// observer and log probe.
//
// Two modes, because the characterisation methods also run on the baseline build, where no
// constructor seam exists (docs/dexter/downloads-safety-web-typescript-plan.md section 3):
// - `seamed`: the seams are passed to the constructor as its fifth argument (DLSF-C-103). The module
//   seam is pointed at a source that refuses every request, so a manager that ignores the
//   constructor's source fails the test instead of reaching the network.
// - `baseline`: the module seam `setDownloadGetForTests`, real time, and free space supplied by
//   answering `fs.statfsSync` through fs-intercept. Steps the checks exempt on the baseline build
//   (two managers, manual-clock steps, a media row's request count) run only in `seamed` mode.
// `DLSF_HARNESS_MODE=seamed|baseline` picks one; otherwise `seamed` once `downloads/download-seams.ts`
// (the plan's seam module) exists, else `baseline`.
import { createHash } from 'node:crypto'
import { closeSync, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { TestContext } from 'node:test'
import * as downloads from '../../downloads'
import type { DownloadRecord, DownloadStatus } from '../../downloads'
import type { DownloadGet } from '../../http-get'
import { armFsIntercept, CALL_KINDS, type FsIntercept } from '../../../test/test-support/fs-intercept'
import { tmpDir } from '../../../test-support/tmp'
import { SourceStub } from './source-stub'

export type HarnessMode = 'seamed' | 'baseline'

export const HF_TOKEN = 'hf_DLSFTESTTOKEN0000'
const DEFAULT_FREE_BYTES = 1e15
const WAIT_LIMIT_MS = 20_000

const here = dirname(fileURLToPath(import.meta.url))
const SEAM_MODULE = join(here, '..', '..', 'download-seams.ts')

export function harnessMode(): HarnessMode {
  const asked = process.env.DLSF_HARNESS_MODE
  if (asked === 'seamed' || asked === 'baseline') return asked
  return existsSync(SEAM_MODULE) ? 'seamed' : 'baseline'
}

/** A clock and timer source the test advances by hand; timers fire in due order. */
export class ManualClock {
  private time = 1_750_000_000_000
  private nextHandle = 1
  private readonly timers = new Map<number, { due: number; fire: () => void }>()

  now(): number {
    return this.time
  }

  setTimeout(fire: () => void, ms: number): unknown {
    const handle = this.nextHandle++
    this.timers.set(handle, { due: this.time + Math.max(0, ms), fire })
    return { handle, unref: () => undefined, ref: () => undefined }
  }

  clearTimeout(timer: unknown): void {
    const handle = (timer as { handle?: number } | null)?.handle
    if (handle !== undefined) this.timers.delete(handle)
  }

  pendingTimers(): number {
    return this.timers.size
  }

  async advance(ms: number): Promise<void> {
    const until = this.time + ms
    for (;;) {
      const next = [...this.timers.entries()].filter(([, timer]) => timer.due <= until).sort((a, b) => a[1].due - b[1].due)[0]
      if (!next) break
      this.timers.delete(next[0])
      this.time = next[1].due
      next[1].fire()
      await settleMicrotasks()
    }
    this.time = until
    await settleMicrotasks()
  }
}

export interface RepoFile {
  rfilename: string
  bytes: Buffer
  sha256?: string | null
}

export interface RigOptions {
  mode?: HarnessMode
  concurrency?: number
  /** Repos the expander lists: `owner/name` to its files. */
  repos?: Record<string, RepoFile[]>
  /** The commit the expander reports for every repo (a 40-hex id), or none. */
  commit?: string
  /** The HTTP source instead of the in-process source stub (the real client over name routing). */
  get?: DownloadGet
}

/** One manager under test with everything around it. */
export class DownloadRig {
  readonly mode: HarnessMode
  readonly root: string
  readonly modelDir: string
  readonly dataDir: string
  readonly source = new SourceStub()
  readonly clock = new ManualClock()
  /** Lines the log probe captured, warnings first in order. */
  readonly warnings: string[] = []
  readonly settled: Array<'ok' | 'fail' | 'cancelled'> = []
  rescans = 0
  /** When set, every log write throws after it was captured (DLSF-C-105: a failing log write is ignored). */
  logFailure: Error | null = null
  rescanFailure: Error | null = null
  settledFailure: Error | null = null
  manager!: downloads.DownloadManager
  readonly fs: FsIntercept
  private readonly freeSpace = new Map<string, number | null>()
  private readonly options: RigOptions
  private readonly restoreProbes: Array<() => void> = []

  constructor(t: TestContext, options: RigOptions = {}) {
    this.mode = options.mode ?? harnessMode()
    this.options = options
    this.root = tmpDir('dlsf-')
    this.modelDir = join(this.root, 'models')
    this.dataDir = join(this.root, 'data')
    mkdirSync(this.modelDir, { recursive: true })
    mkdirSync(this.dataDir, { recursive: true })
    this.fs = armFsIntercept()
    this.captureConsoleWarnings()
    this.installModuleSeam()
    if (this.mode === 'baseline') this.answerFreeSpaceThroughStatfs()
    t.after(() => this.close())
  }

  /** Makes a manager on this rig's folders (a restart makes another on the same ones). */
  start(): downloads.DownloadManager {
    const Manager = downloads.DownloadManager as unknown as new (...args: unknown[]) => downloads.DownloadManager
    const args: unknown[] = [this.store(), () => this.rescan(), () => ({ Authorization: `Bearer ${HF_TOKEN}` }), this.expander()]
    if (this.mode === 'seamed') args.push(this.seams())
    this.manager = new Manager(...args)
    this.manager.onSettled = (outcome) => {
      this.settled.push(outcome)
      if (this.settledFailure) throw this.settledFailure
    }
    return this.manager
  }

  /** The seams a candidate manager takes (plan section 5.1): source, free space, clock and warning sink. */
  seams(get: DownloadGet = this.options.get ?? this.source.get): Record<string, unknown> {
    return {
      get,
      freeSpace: (dir: string) => this.freeAt(dir),
      clock: this.clock,
      warn: (line: string) => this.log(line),
    }
  }

  /** Writes a download list as a previous run left it (call before {@link start}). */
  seedList(entries: Array<Record<string, unknown>>): void {
    writeBytes(this.manifestPath(), Buffer.from(JSON.stringify({ version: 1, entries }, null, 2)))
  }

  setFreeSpace(folder: string, bytes: number | null): void {
    this.freeSpace.set(folder, bytes)
  }

  /** `stop`: stop() then a new manager. `hard_kill`: a crash image of both folders taken now, the old
   *  manager abandoned (stopped only so it no longer writes), the image put back, then a new manager. */
  async restart(kind: 'stop' | 'hard_kill'): Promise<downloads.DownloadManager> {
    if (kind === 'stop') {
      await this.manager.stop()
      return this.start()
    }
    return this.restartFromImage(crashImage(this.root, [this.modelDir, this.dataDir]))
  }

  /** A crash image of the model and data folders as they are at this instant (call it from an fs-intercept
   *  action to stand for the daemon being killed between two calls). */
  crashImageNow(): { restore(): void } {
    return crashImage(this.root, [this.modelDir, this.dataDir])
  }

  /** Abandons the running manager (stopped only so it no longer writes), puts `image` back, and starts anew. */
  async restartFromImage(image: { restore(): void }): Promise<downloads.DownloadManager> {
    await this.manager.stop()
    image.restore()
    return this.start()
  }

  row(id: string): DownloadRecord {
    const found = this.manager.list().find((row) => row.id === id)
    if (!found) throw new Error(`no row ${id} in the list`)
    return found
  }

  async waitFor(id: string, reached: (row: DownloadRecord) => boolean, what: string): Promise<DownloadRecord> {
    const deadline = Date.now() + WAIT_LIMIT_MS
    for (;;) {
      const row = this.manager.list().find((candidate) => candidate.id === id)
      if (row && reached(row)) return row
      if (Date.now() > deadline) {
        throw new Error(`row ${id} never reached "${what}"; it reads ${row ? `${row.status} ${row.received}/${row.total} ${row.error ?? ''}` : 'absent'}`)
      }
      await new Promise((wake) => setTimeout(wake, 5))
    }
  }

  waitForStatus(id: string, ...statuses: DownloadStatus[]): Promise<DownloadRecord> {
    return this.waitFor(id, (row) => statuses.includes(row.status), statuses.join(' or '))
  }

  waitSettled(id: string): Promise<DownloadRecord> {
    return this.waitForStatus(id, 'done', 'error', 'cancelled')
  }

  /** The `[downloads]` warnings captured so far. */
  downloadWarnings(): string[] {
    return this.warnings.filter((line) => line.startsWith('[downloads]'))
  }

  manifestPath(): string {
    return join(this.dataDir, 'downloads', 'manifest.json')
  }

  provenancePath(): string {
    return join(this.dataDir, 'downloads', 'provenance.json')
  }

  close(): void {
    if (this.manager) void this.manager.stop()
    for (const restore of this.restoreProbes.splice(0).reverse()) restore()
    this.fs.disarm()
  }

  private log(line: string): void {
    this.warnings.push(line)
    if (this.logFailure) throw this.logFailure
  }

  private store(): unknown {
    const config = () => ({
      primaryModelDir: this.modelDir,
      modelDirs: [this.modelDir],
      ...(this.options.concurrency === undefined ? {} : { downloadConcurrency: this.options.concurrency }),
    })
    return { dir: () => this.dataDir, snapshot: config, read: config }
  }

  private expander(): (repo: string, rfilename: string) => Promise<unknown> {
    return async (repo, rfilename) => {
      const listed = this.options.repos?.[repo]
      if (!listed) throw new Error(`the expander lists no repo ${repo}`)
      const files = listed.filter((file) => sameModel(file.rfilename, rfilename))
      return {
        dir: '',
        files: files.map((file) => ({
          rfilename: file.rfilename,
          size: file.bytes.length,
          sha256: file.sha256 === null ? undefined : (file.sha256 ?? sha256(file.bytes)),
          mmproj: false,
        })),
        ...(this.options.commit ? { commit: this.options.commit } : {}),
      }
    }
  }

  private rescan(): void {
    this.rescans++
    if (this.rescanFailure) throw this.rescanFailure
  }

  private freeAt(dir: string): number | null {
    let best: { length: number; bytes: number | null } | undefined
    for (const [folder, bytes] of this.freeSpace) {
      const rel = relative(folder, dir)
      if (rel.startsWith('..') || rel.startsWith('/')) continue
      if (!best || folder.length > best.length) best = { length: folder.length, bytes }
    }
    return best ? best.bytes : DEFAULT_FREE_BYTES
  }

  private answerFreeSpaceThroughStatfs(): void {
    this.fs.rule({
      path: (path) => path.startsWith(this.root),
      methods: CALL_KINDS.freeSpace,
      answer: (call) => {
        const bytes = this.freeAt(call.path)
        if (bytes === null) throw Object.assign(new Error(`EIO: statfs '${call.path}'`), { code: 'EIO' })
        return { type: 0, bsize: 1, blocks: bytes, bfree: bytes, bavail: bytes, files: 0, ffree: 0 }
      },
    })
  }

  private installModuleSeam(): void {
    const setSeam = (downloads as { setDownloadGetForTests?: (get: DownloadGet) => unknown }).setDownloadGetForTests
    if (typeof setSeam !== 'function') return
    const refusing: DownloadGet = async (url) => {
      throw new Error(`the manager requested ${url} through the module seam, not the source it was made with`)
    }
    setSeam(this.mode === 'baseline' ? (this.options.get ?? this.source.get) : refusing)
  }

  private captureConsoleWarnings(): void {
    const original = console.warn
    console.warn = (...args: unknown[]) => this.log(args.map(String).join(' '))
    this.restoreProbes.push(() => {
      console.warn = original
    })
  }
}

/** A crash image of `folders` (hard links kept as links), restored over them by `restore()`. */
export function crashImage(root: string, folders: string[]): { restore(): void } {
  const imageRoot = join(root, `.crash-image-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  const copies = folders.map((folder) => {
    const copy = join(imageRoot, relative(root, folder))
    copyTreeKeepingLinks(folder, copy)
    return { folder, copy }
  })
  return {
    restore(): void {
      for (const { folder, copy } of copies) {
        rmSync(folder, { recursive: true, force: true })
        copyTreeKeepingLinks(copy, folder)
      }
      rmSync(imageRoot, { recursive: true, force: true })
    },
  }
}

/** Copies a folder tree; two names of one file in the source are two names of one file in the copy. */
export function copyTreeKeepingLinks(from: string, to: string, seen = new Map<string, string>()): void {
  mkdirSync(to, { recursive: true })
  for (const name of readdirSync(from)) {
    const source = join(from, name)
    const target = join(to, name)
    const stat = lstatSync(source)
    if (stat.isDirectory()) {
      copyTreeKeepingLinks(source, target, seen)
      continue
    }
    const identity = `${stat.dev}:${stat.ino}`
    const first = seen.get(identity)
    if (first) linkSync(first, target)
    else {
      copyFileSync(source, target)
      seen.set(identity, target)
    }
  }
}

/** Every file under `folder` with its size, as `path relative to folder` → bytes. */
export function listFolder(folder: string): Map<string, number> {
  const out = new Map<string, number>()
  if (!existsSync(folder)) return out
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      const stat = statSync(path)
      if (stat.isDirectory()) walk(path)
      else out.set(relative(folder, path), stat.size)
    }
  }
  walk(folder)
  return out
}

export function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function fileSha256(path: string): string {
  return sha256(readFileSync(path))
}

/** Writes a fixture file whole: to a temporary name, then renamed into place. */
export function writeBytes(path: string, bytes: Buffer): void {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.fixture-tmp`
  const fd = openSync(temporary, 'w')
  try {
    writeSync(fd, bytes)
  } finally {
    closeSync(fd)
  }
  renameSync(temporary, path)
}

/** How long `python3 -B tools/reference/dlsf_fixtures.py --large` may take to write its files. */
const LARGE_FIXTURES_DEADLINE_MS = 600_000

/** `<dir>/model-1gib.gguf` of `tools/reference/dlsf_fixtures.py --large`, written there when missing. */
export function largeModelFile(dir: string): string {
  const path = join(dir, 'model-1gib.gguf')
  if (existsSync(path)) return path
  const generator = join(here, '..', '..', '..', '..', '..', 'tools', 'reference', 'dlsf_fixtures.py')
  const run = spawnSync('python3', ['-B', generator, '--large', dir], { stdio: 'inherit', timeout: LARGE_FIXTURES_DEADLINE_MS })
  if (run.status !== 0) throw new Error(`dlsf_fixtures.py --large failed: ${run.error?.message ?? `exit ${run.status}`}`)
  return path
}

/** Judges a captured warning by the reference rule `tools/reference/dlsf_warning_line.py`. */
export function judgeWarningLine(line: string, downloadId: string | null, secrets: string[]): { valid: boolean; problems: string[] } {
  const repoRoot = join(here, '..', '..', '..', '..', '..')
  const script = [
    'import json, sys',
    `sys.path.insert(0, ${JSON.stringify(join(repoRoot, 'tools', 'reference'))})`,
    'from dlsf_warning_line import evaluate',
    'print(json.dumps(evaluate(json.load(sys.stdin))))',
  ].join('\n')
  const run = spawnSync('python3', ['-B', '-I', '-c', script], {
    input: JSON.stringify({ line, download_id: downloadId, secrets }),
    encoding: 'utf8',
  })
  if (run.status !== 0) throw new Error(`dlsf_warning_line failed: ${run.stderr}`)
  return JSON.parse(run.stdout) as { valid: boolean; problems: string[] }
}

/** A split GGUF's shards are one model (the expander returns them all); any other file is its own. */
function sameModel(listed: string, asked: string): boolean {
  const shard = /^(.*)-\d{5}-of-(\d{5})\.gguf$/
  const a = shard.exec(listed)
  const b = shard.exec(asked)
  return a && b ? a[1] === b[1] && a[2] === b[2] : listed === asked
}

async function settleMicrotasks(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((wake) => setImmediate(wake))
}
