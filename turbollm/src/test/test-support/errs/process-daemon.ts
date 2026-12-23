// The separate-process daemons of flow:errs-daemon-stderr (checks.md): a test entry run as a process of its own
// (`node --import tsx`), booting the daemon in that process with the test seams, with its standard output and
// standard error captured apart. The entries are written at test time into a temp folder and import the daemon's
// modules by file URL.
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { record } from '../../../test-support/stand-in-daemon'
import { tmpDir } from '../../../test-support/tmp'
import { writeFileAtomicSync } from '../../../util/atomic-write'

const require = createRequire(import.meta.url)
const SRC = fileURLToPath(new URL('../../../', import.meta.url))
const TSX_LOADER = pathToFileURL(require.resolve('tsx')).href
const RUN_DEADLINE_MS = 90_000

/** The file URL of a module under src/, for an entry's imports. */
export function moduleUrl(relative: string): string {
  return JSON.stringify(pathToFileURL(join(SRC, relative)).href)
}

export interface ProcessRun {
  stdout: string
  stderr: string
  code: number | null
}

/** Runs `entry` (a TS module body that exits when done) as its own process; resolves with what it wrote. With
 *  `stopWhen`, the process is ended (SIGTERM) once its standard output matches, as a user stops a running daemon. */
export async function runDaemonProcess(entry: string, options: { env?: NodeJS.ProcessEnv; stopWhen?: RegExp } = {}): Promise<ProcessRun> {
  const dir = tmpDir('tllm-errs-process-')
  const file = join(dir, 'entry.mts')
  writeFileAtomicSync(file, entry)
  const child = spawn(process.execPath, ['--import', TSX_LOADER, file], { cwd: dir, env: { ...process.env, ...options.env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  record(child.pid)
  let stdout = ''
  let stderr = ''
  let stopping = false
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk
    if (options.stopWhen && !stopping && options.stopWhen.test(stdout)) {
      stopping = true
      setTimeout(() => child.kill('SIGTERM'), 500)
    }
  })
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk
  })
  const code = await new Promise<number | null>((resolve) => {
    const timer = setTimeout(() => child.kill('SIGKILL'), RUN_DEADLINE_MS)
    child.once('exit', (exitCode) => {
      clearTimeout(timer)
      resolve(exitCode)
    })
  })
  return { stdout, stderr, code }
}

/** The lines of `text` holding every one of `names`. */
export function linesNaming(text: string, names: readonly string[]): string[] {
  return text.split('\n').filter((line) => names.every((name) => line.includes(name)))
}
