// Retries `npm publish` through transient registry / Sigstore failures, never through real ones.
//
//   node core/scripts/npm-publish-retry.mjs [npm publish args...]     (run inside the package folder)
//
// Release run 48790316110 failed five times in a row on `TLOG_CREATE_ENTRY_ERROR ... (500) unexpected
// result from transparency log`: a Sigstore outage, not a bad package. A failure is retried only when
// npm's own output names a transient cause (see classifyNpmFailure), with exponential backoff. After
// each transient failure the registry is asked whether the version landed anyway (a publish can succeed
// server-side while the client errors); if it did, the helper stops instead of publishing over it.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** Waits before attempt 2, 3, 4 and 5. */
export const DEFAULT_RETRY_DELAYS_MS = [10_000, 30_000, 60_000, 120_000]

// Checked first: a real refusal is never retried, even when its text also mentions a 5xx.
const PERMANENT = /\b(E400|E401|E403|E404|E409|EPUBLISHCONFLICT|EUSAGE)\b|cannot publish over|previously published/i
const TRANSIENT = [
  /TLOG_CREATE_ENTRY_ERROR/,
  /error creating tlog entry/i,
  /\bE(?:5\d\d|429|TIMEDOUT|CONNRESET|AI_AGAIN|SOCKETTIMEDOUT)\b/,
  /\(5\d\d\)/,
  /\b5\d\d (?:Internal Server Error|Bad Gateway|Service Unavailable|Gateway Time-?out)/i,
  /\b429 Too Many Requests/i,
  /socket hang up/i,
]

/** 'transient' only when npm's output names a known transient cause; anything else is permanent. */
export function classifyNpmFailure(output) {
  if (PERMANENT.test(output)) return 'permanent'
  return TRANSIENT.some((pattern) => pattern.test(output)) ? 'transient' : 'permanent'
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function lastErrorLines(output) {
  return output.trim().split('\n').slice(-6).join('\n')
}

/**
 * Runs `runNpm(args, cwd)` until it succeeds, fails permanently, or the delays run out.
 * Returns 'published' or 'already published' (the registry has the version after a transient error).
 */
export function publishWithRetry({
  runNpm,
  args,
  cwd,
  isPublished,
  delaysMs = DEFAULT_RETRY_DELAYS_MS,
  sleep = sleepSync,
  log = console.error,
}) {
  const attempts = delaysMs.length + 1
  for (let attempt = 1; ; attempt += 1) {
    const run = runNpm(args, cwd)
    if (run.status === 0) return 'published'
    const output = `${run.stderr ?? ''}\n${run.stdout ?? ''}`
    const failure = `npm ${args.join(' ')} failed in ${cwd} (exit ${run.status})`
    if (classifyNpmFailure(output) === 'permanent') throw new Error(`${failure}\n${lastErrorLines(output)}`)
    if (attempt < attempts) {
      const delay = delaysMs[attempt - 1]
      log(`transient npm failure (attempt ${attempt} of ${attempts}); retrying in ${delay / 1000}s`)
      sleep(delay)
    }
    if (isPublished()) return 'already published'
    if (attempt >= attempts) throw new Error(`${failure} after ${attempts} attempts\n${lastErrorLines(output)}`)
  }
}

/** The real npm: its output is captured for classification and echoed so the job log keeps the build log and npm's
 *  reason. */
export function spawnNpm(args, cwd) {
  const options = npmSpawnOptions(cwd)
  const run =
    process.platform === 'win32'
      ? spawnSync(`npm ${args.join(' ')}`, { ...options, shell: true })
      : spawnSync('npm', args, options)
  echoNpmOutput(run)
  return { status: run.status ?? 1, stdout: run.stdout ?? '', stderr: run.stderr ?? '' }
}

/** A publish runs the package's build, whose log can pass spawnSync's 1 MiB default buffer: npm would then be killed
 *  with ENOBUFS, which reads as a permanent failure. */
const NPM_MAX_BUFFER_BYTES = 64 * 1024 * 1024

export function npmSpawnOptions(cwd) {
  return { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: NPM_MAX_BUFFER_BYTES }
}

export function echoNpmOutput(run, streams = process) {
  if (run.stdout) streams.stdout.write(run.stdout)
  if (run.stderr) streams.stderr.write(run.stderr)
}

/** True when the registry reports exactly this version for the package. */
export function versionOnRegistry(runNpm, packageSpec, version, cwd) {
  const view = runNpm(['view', packageSpec, 'version'], cwd)
  return view.status === 0 && view.stdout.trim() === version
}

function main() {
  const { name, version } = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
  const cwd = process.cwd()
  const outcome = publishWithRetry({
    runNpm: spawnNpm,
    args: ['publish', ...process.argv.slice(2)],
    cwd,
    isPublished: () => versionOnRegistry(spawnNpm, `${name}@${version}`, version, cwd),
  })
  console.log(`${name}@${version}: ${outcome}`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  }
}
