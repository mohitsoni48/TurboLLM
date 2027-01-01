// Archive harness for the downloads-safety engine archive checks (contract:dlsf-zip-upload-rules,
// contract:dlsf-release-zip-rules, contract:dlsf-zip-staging-cleanup, contract:dlsf-zip-link-cap and
// measure:dlsf-archive-memory). It drives the daemon's real entry points: the engine zip upload route on a Hono app
// with a minimal Deps double (as api/engines-zip-upload.test.ts boots it), and installReleaseAsset with a fake GitHub
// whose asset body streams from disk. Archives come from tools/reference/dlsf_fixtures.py at test time (the 2 GiB
// cases are sparse files), and every upload body streams from disk, so no archive sits whole in test memory.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { Hono } from 'hono'
import { registerApi } from '../../../api/routes'
import type { Deps } from '../../../deps'
import { armFsIntercept, CALL_KINDS, type FsCall, type FsIntercept } from '../../../test/test-support/fs-intercept'
import { tmpDir } from '../../../test-support/tmp'
import { writeFileAtomicSync } from '../../../util/atomic-write'
import { probe, type ProbeResult } from '../../probe'
import { installReleaseAsset, type ReleaseInstallResult } from '../../release-install'
import { ZIP_BUILD_MARKER } from '../../zip-reader'

/** Why every archive check skips off Linux. DLSF_ARCHIVE_ANY_OS=1 runs them anyway, only to debug this harness. */
export const LINUX_ONLY_SKIP =
  process.platform === 'linux' || process.env.DLSF_ARCHIVE_ANY_OS === '1'
    ? false
    : 'blocked: DLSF-SF-3, upload selection and daemon-side release zip extraction are Linux behaviours; run on Linux'

/** The version line the stand-in engine program prints, so the real probe accepts it. */
export const ENGINE_VERSION = '1 (dlsf stand-in)'
const ENGINE_PROGRAM = `#!/bin/sh\necho 'version: ${ENGINE_VERSION}'\n`

/** The upload's file name in every upload check: its install folder is build/engine. */
export const UPLOAD_NAME = 'engine.zip'

const TOOLS = fileURLToPath(new URL('../../../../../tools/reference/', import.meta.url))
const GENERATOR_DEADLINE_MS = 600_000
const generatedDirs = new Map<string, string>()

/** `<case>.zip` of vectors/dlsf_zip_verdict.json, written once per install marker name and test process. */
export function caseArchive(caseId: string, installMarker: string = ZIP_BUILD_MARKER): string {
  const path = join(caseArchiveDir(installMarker), `${caseId}.zip`)
  assert.ok(existsSync(path), `dlsf_fixtures.py wrote no ${caseId}.zip`)
  return path
}

function caseArchiveDir(installMarker: string): string {
  const known = generatedDirs.get(installMarker)
  if (known) return known
  const dir = tmpDir('dlsf-zips-')
  runGenerator(['--zips', dir, '--install-marker', installMarker, '--engine-program', engineProgramPath()])
  generatedDirs.set(installMarker, dir)
  return dir
}

/** What `--large` printed: per file its size and SHA-256 (and its large member's). */
export interface LargeArchives {
  dir: string
  report: Record<string, { bytes: number; sha256: string; member_sha256?: string; written?: string[] }>
}

const generatedLarge = new Map<'large', LargeArchives>()

/** The `--large` files, written once per test process. */
export function largeArchives(): LargeArchives {
  const known = generatedLarge.get('large')
  if (known) return known
  const dir = tmpDir('dlsf-large-')
  const printed = runGenerator(['--large', dir, '--engine-program', engineProgramPath()])
  const large = { dir, report: JSON.parse(printed) as LargeArchives['report'] }
  generatedLarge.set('large', large)
  return large
}

/** Every file name under root (posix, relative), without reading any file. */
export function namesUnder(root: string): string[] {
  return [...stagingSnapshot([root]).keys()].map((path) => relative(root, path).split(sep).join('/')).sort()
}

/** Memory probe: the process's resident memory sampled every 50 ms; extra memory is the peak during the operation
 *  minus the level just before it started. */
export class MemoryProbe {
  private readonly before = process.memoryUsage.rss()
  private peak = this.before
  private readonly timer = setInterval(() => this.sample(), 50)

  stop(): number {
    clearInterval(this.timer)
    this.sample()
    return this.peak - this.before
  }

  private sample(): void {
    this.peak = Math.max(this.peak, process.memoryUsage.rss())
  }
}

function runGenerator(args: string[]): string {
  const run = spawnSync('python3', ['-B', 'dlsf_fixtures.py', ...args], { cwd: TOOLS, encoding: 'utf8', timeout: GENERATOR_DEADLINE_MS })
  assert.equal(run.status, 0, `tools/reference/dlsf_fixtures.py ${args[0]} failed: ${run.stderr || run.error?.message}`)
  return run.stdout
}

function engineProgramPath(): string {
  const known = generatedDirs.get('engine-program')
  if (known) return known
  const path = join(tmpDir('dlsf-engine-'), 'llama-server')
  writeFileAtomicSync(path, ENGINE_PROGRAM, { mode: 0o755 })
  generatedDirs.set('engine-program', path)
  return path
}

/** The bytes the generator gives a member of the vector: the engine program, or its deterministic filler. */
export function memberBytes(archiveName: string, size: number): Buffer {
  if (archiveName === 'bin/llama-server') return Buffer.from(ENGINE_PROGRAM)
  const seed = createHash('sha256').update(archiveName).digest()
  return Buffer.concat(Array.from({ length: Math.ceil(size / seed.length) }, () => seed)).subarray(0, size)
}

export const LIBGGML_BYTES = memberBytes('lib/libggml.so', 2048)
export const README_BYTES = memberBytes('README.txt', 300)

export interface FileFacts {
  size: number
  sha256: string
  /** A regular file, not a link. */
  regular: boolean
}

/** Every file under root by its posix path relative to root, with size and SHA-256 (small trees only). */
export function filesUnder(root: string): Map<string, FileFacts> {
  const found = new Map<string, FileFacts>()
  if (!existsSync(root)) return found
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        visit(path)
        continue
      }
      const regular = lstatSync(path).isFile()
      const bytes = regular ? readFileSync(path) : Buffer.alloc(0)
      found.set(relative(root, path).split(sep).join('/'), { size: bytes.length, sha256: sha256(bytes), regular })
    }
  }
  visit(root)
  return found
}

export function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** The SHA-256 of a file read as a stream, for members too large to hold. */
export async function sha256OfFile(path: string): Promise<string> {
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(path)) digest.update(chunk as Buffer)
  return digest.digest('hex')
}

export function sortedNames(files: Map<string, FileFacts>): string[] {
  return [...files.keys()].sort()
}

/** The daemon's data folder and the engine zip upload route on a real Hono app. */
export interface UploadWorld {
  dataDir: string
  enginesRoot: string
  installDir: string
  app: Hono
}

export function uploadWorld(): UploadWorld {
  const dataDir = tmpDir('dlsf-upload-')
  const enginesRoot = join(dataDir, 'engines')
  const app = new Hono()
  registerApi(app, uploadDeps(dataDir))
  return { dataDir, enginesRoot, installDir: join(enginesRoot, 'build', 'engine'), app }
}

/** The Deps the upload route reads, for a host caller with no engine running and nothing registered. */
function uploadDeps(dataDir: string): Deps {
  const cfg = {
    daemon: { lanBind: false, requireApiKey: false, port: 6996, machineId: 'm', machineName: 'test' },
    apiKeys: [],
    links: [],
    telemetry: { level: 'off', machineId: 'm' },
  }
  return {
    version: 'test',
    store: { snapshot: () => cfg, read: () => cfg, dir: () => dataDir },
    manager: {
      status: () => ({ state: 'stopped', err: null, port: 0, pid: 0, model: null }),
      currentOpts: () => null,
    },
    provision: { get: () => ({ active: false }) },
    build: { isActive: () => false },
    registry: {
      active: () => undefined,
      list: () => ({ engines: [], activeEngineId: '' }),
      customSources: () => [],
      refresh: () => undefined,
    },
  } as unknown as Deps
}

/** The route's answer: its status and, for a refusal, the error envelope's code and message. */
export interface UploadAnswer {
  status: number
  code?: string
  message?: string
  found?: boolean
  binPath?: string
  version?: string
}

/** Holds the upload body once `atFileBytes` of the archive are sent, until released. */
export class UploadPause {
  readonly reached: Promise<void>
  private readonly gate: Promise<void>
  private signalReached: () => void = () => undefined
  private open: () => void = () => undefined

  constructor(readonly atFileBytes: number) {
    this.reached = new Promise((done) => (this.signalReached = done))
    this.gate = new Promise((done) => (this.open = done))
  }

  async hold(): Promise<void> {
    this.signalReached()
    await this.gate
  }

  release(): void {
    this.open()
  }
}

export interface UploadOptions {
  fileName?: string
  pause?: UploadPause
  /** The body fails after this many bytes of the archive, as a client that went away. */
  abortAfterFileBytes?: number
}

/** POST /api/v1/engines/zip with the archive streamed from disk as the multipart `file` part. */
export async function uploadArchive(app: Hono, archivePath: string, options: UploadOptions = {}): Promise<UploadAnswer> {
  const boundary = `dlsf-${createHash('sha256').update(archivePath).digest('hex').slice(0, 16)}`
  const body = ReadableStream.from(multipartBody(archivePath, boundary, options))
  const response = await app.request('/api/v1/engines/zip', {
    method: 'POST',
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    body,
    duplex: 'half',
  } as RequestInit)
  return answerOf(response)
}

async function* multipartBody(archivePath: string, boundary: string, options: UploadOptions): AsyncGenerator<Uint8Array> {
  const fileName = options.fileName ?? UPLOAD_NAME
  yield Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: application/zip\r\n\r\n`,
  )
  yield* archiveChunks(archivePath, options)
  yield Buffer.from(`\r\n--${boundary}--\r\n`)
}

const CHUNK_BYTES = 1024 * 1024

async function* archiveChunks(archivePath: string, options: UploadOptions): AsyncGenerator<Uint8Array> {
  const handle = await open(archivePath, 'r')
  try {
    const size = (await handle.stat()).size
    const stops = [options.pause?.atFileBytes, options.abortAfterFileBytes].filter((n): n is number => n !== undefined)
    let sent = 0
    while (sent < size) {
      const nextStop = stops.find((stop) => stop > sent) ?? size
      const length = Math.min(CHUNK_BYTES, nextStop - sent)
      const chunk = Buffer.alloc(length)
      await handle.read(chunk, 0, length, sent)
      sent += length
      yield chunk
      if (sent === options.abortAfterFileBytes) throw new Error(`dlsf client went away after ${sent} bytes`)
      if (sent === options.pause?.atFileBytes) await options.pause.hold()
    }
  } finally {
    await handle.close()
  }
}

async function answerOf(response: Response): Promise<UploadAnswer> {
  const text = await response.text()
  const parsed = text.startsWith('{') ? (JSON.parse(text) as Record<string, unknown>) : {}
  const error = parsed.error as { code?: string; message?: string } | undefined
  return {
    status: response.status,
    code: error?.code,
    message: error?.message,
    found: parsed.found as boolean | undefined,
    binPath: parsed.binPath as string | undefined,
    version: parsed.version as string | undefined,
  }
}

/** Installs zv-001 as the working install every refusal must leave as it is. */
export async function installWorking(world: UploadWorld): Promise<void> {
  const answer = await uploadArchive(world.app, caseArchive('zv-001'))
  assert.equal(answer.status, 200, `the working install failed: ${JSON.stringify(answer)}`)
  assert.equal(answer.found, true)
}

/** The working install still starts: the daemon's own probe runs its binary and reads its version. */
export async function assertWorkingInstallStarts(world: UploadWorld): Promise<void> {
  const result: ProbeResult = await probe(join(world.installDir, 'llama-server'))
  assert.equal(result.version, ENGINE_VERSION)
}

/** Writes the daemon makes into an install's temporary folder (`build/.<slug>-<id>.tmp`) while `action` runs. */
export async function writesIntoInstallTemp<T>(enginesRoot: string, action: () => Promise<T>): Promise<{ value: T; writes: FsCall[] }> {
  const buildRoot = join(enginesRoot, 'build') + sep
  const inTemp = (path: string) => path.startsWith(buildRoot) && /^\.[^/\\]+\.tmp([/\\]|$)/.test(path.slice(buildRoot.length))
  const intercept = armFsIntercept()
  intercept.rule({ path: inTemp })
  try {
    const value = await action()
    return { value, writes: intercept.callsOn(inTemp, CALL_KINDS.write) }
  } finally {
    intercept.disarm()
  }
}

/** A release install of one archive: its result or error, what `inspect` read of its extraction destination when the
 *  job probed the binary (undefined when it never got there), and every write under the engines folder (the archive's
 *  own download included). */
export interface ReleaseRun<T> {
  result?: ReleaseInstallResult
  error?: unknown
  inspected?: T
  writes: FsCall[]
  archiveName: string
}

/** A release outcome whose extraction destination was listed with every file's bytes. */
export interface ReleaseOutcome extends ReleaseRun<Map<string, FileFacts>> {
  extracted: Map<string, FileFacts> | null
}

const RELEASE_ASSET = 'llama-b1-bin-ubuntu-x64.zip'

export async function installReleaseArchive(archivePath: string): Promise<ReleaseOutcome> {
  const run = await runReleaseInstall(archivePath, async (destination) => filesUnder(destination))
  return { ...run, extracted: run.inspected ?? null }
}

export async function runReleaseInstall<T>(archivePath: string, inspect: (destination: string) => Promise<T>): Promise<ReleaseRun<T>> {
  const enginesRoot = tmpDir('dlsf-release-')
  const run: ReleaseRun<T> = { writes: [], archiveName: RELEASE_ASSET }
  const underRoot = (path: string) => path.startsWith(enginesRoot + sep)
  const intercept = armFsIntercept()
  intercept.rule({ path: underRoot })
  const probeFn = async (bin: string): Promise<ProbeResult> => {
    run.inspected = await inspect(extractionDestination(enginesRoot))
    return probe(bin)
  }
  try {
    run.result = await installReleaseAsset(enginesRoot, { repo: 'o/r', tag: 'b1', asset: RELEASE_ASSET }, {
      probeFn,
      fetchImpl: fakeGithub(archivePath),
    })
  } catch (error) {
    run.error = error
  } finally {
    intercept.disarm()
  }
  run.writes = intercept.callsOn(underRoot, CALL_KINDS.write)
  return run
}

/** The release job's extraction destination, `build/.<slug>-<id>.stage/raw`, while the job runs. */
export function extractionDestination(enginesRoot: string): string {
  const buildRoot = join(enginesRoot, 'build')
  const stage = readdirSync(buildRoot).find((name) => name.startsWith('.') && name.endsWith('.stage'))
  assert.ok(stage, `no staging folder under ${buildRoot}`)
  return join(buildRoot, stage, 'raw')
}

/** A GitHub that knows one release with one Linux zip asset, served as a stream from disk. Any other address
 *  fails the fetch, so no test reaches a real host. */
function fakeGithub(archivePath: string): typeof fetch {
  const assetUrl = `https://objects.dlsf.test/${RELEASE_ASSET}`
  const size = statSync(archivePath).size
  const release = {
    tag_name: 'b1',
    published_at: '2026-09-25T10:00:00Z',
    prerelease: false,
    assets: [{ name: RELEASE_ASSET, browser_download_url: assetUrl, size }],
  }
  return (async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url.includes('/releases/tags/')) return Response.json(release)
    if (url === assetUrl) {
      const body = Readable.toWeb(createReadStream(archivePath)) as ReadableStream<Uint8Array>
      return new Response(body, { headers: { 'content-length': String(size) } })
    }
    throw new Error(`dlsf fake GitHub: no real host may be reached (${url})`)
  }) as typeof fetch
}

/** The writes of a release outcome to one extracted member, by its path inside the destination. */
export function writesToMember(outcome: ReleaseRun<unknown>, member: string): FsCall[] {
  const suffix = `${sep}raw${sep}${member.split('/').join(sep)}`
  return outcome.writes.filter((call) => call.path.endsWith(suffix))
}

/** Writes of archive members anywhere under the engines folder: every write but the download of the archive itself
 *  (`<asset>` or `<asset>.part` in the staging folder). */
export function memberWrites(outcome: ReleaseRun<unknown>): FsCall[] {
  const download = `${sep}${outcome.archiveName}`
  return outcome.writes.filter((call) => !call.path.endsWith(download) && !call.path.endsWith(`${download}.part`))
}

/** Staging probe: every file under the given folders, by absolute path, with its size. */
export function stagingSnapshot(roots: readonly string[]): Map<string, number> {
  const found = new Map<string, number>()
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) visit(path)
      else found.set(path, lstatSync(path).size)
    }
  }
  for (const root of roots) if (existsSync(root)) visit(root)
  return found
}

/** The first open or write the daemon makes on a path `isStaging` accepts, or none by the deadline. */
export async function firstStagingCall(intercept: FsIntercept, isStaging: (path: string) => boolean, deadlineMs: number): Promise<FsCall[]> {
  const seen: FsCall[] = []
  let timer: NodeJS.Timeout | undefined
  await new Promise<void>((done) => {
    timer = setTimeout(done, deadlineMs)
    intercept.rule({
      path: isStaging,
      methods: [...CALL_KINDS.open, ...CALL_KINDS.write],
      times: 1,
      after: (call) => {
        seen.push(call)
        done()
      },
    })
  })
  clearTimeout(timer)
  return seen.slice()
}

/** The line a fresh measure process prints its run on (archive-memory-run.ts). */
export const MEASURE_LINE = 'DLSF-MEASURE '

export type MemoryScenario = 'upload' | 'release-blob' | 'release-names'

/** One run of measure:dlsf-archive-memory: extra memory, what the run wrote or checked, and what it got wrong. */
export interface MeasuredRun {
  extraBytes: number
  detail: string
  problem?: string
}

const RUNNER = fileURLToPath(new URL('./archive-memory-run.ts', import.meta.url))
const RUN_DEADLINE_MS = 1_800_000

/** Runs one scenario in a fresh process, so resident memory before the operation is that run's own and not the high
 *  water an earlier run left in this process. */
export function measureInFreshProcess(scenario: MemoryScenario, archive: string, expected: string): MeasuredRun {
  const run = spawnSync(process.execPath, [...loaderArguments(), RUNNER, scenario, archive, expected], {
    encoding: 'utf8',
    timeout: RUN_DEADLINE_MS,
    maxBuffer: 16 * 1024 * 1024,
  })
  const line = run.stdout.split('\n').find((text) => text.startsWith(MEASURE_LINE))
  assert.ok(line, `${scenario} ${archive}: no measure line (status ${run.status}): ${run.stderr.slice(-2000)}`)
  return JSON.parse(line.slice(MEASURE_LINE.length)) as MeasuredRun
}

/** The --require and --import flags this process was started with (tsx's loader), for a child that runs TypeScript. */
function loaderArguments(): string[] {
  const kept: string[] = []
  const argv = process.execArgv
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index]!
    if (/^--(require|import)=/.test(flag)) kept.push(flag)
    else if ((flag === '--require' || flag === '--import') && index + 1 < argv.length) kept.push(flag, argv[++index]!)
  }
  return kept
}
