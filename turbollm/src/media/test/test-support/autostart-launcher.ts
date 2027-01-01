// The harness's comfy-launcher and process probe (checks.md, Harness): a fixture working folder, whose name holds a
// space, with a start program that, run as the ComfyUI start command in that folder, records its run (working
// directory, full command line, user, process ID) and then starts comfy-stub on the configured port after a set
// delay, or never answers. Every process it records is killed when the test ends (TurboLLM itself never stops a
// ComfyUI it started, MGEN-C-003). Broken variants: a start command whose program does not exist, and a working folder
// path that does not exist. Only loopback is used.
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { tmpDir } from '../../../test-support/tmp'
import { writeFileAtomicSync } from '../../../util/atomic-write'

/** One run of the start program, as it recorded itself. */
export interface LauncherRun {
  cwd: string
  argv: string[]
  uid: number | null
  pid: number
  at: number
}

/** `never`: the program starts and keeps running but ComfyUI never answers. */
export type StartDelay = number | 'never'

const PROGRAM_NAME = 'start-comfy.mts'

/** The start program: records the run, then serves comfy-stub on the port after the delay. */
function programSource(stubModuleUrl: string): string {
  return `import { appendFileSync } from 'node:fs'
const [runsFile, port, delay] = process.argv.slice(2)
appendFileSync(runsFile, JSON.stringify({ cwd: process.cwd(), argv: process.argv, uid: process.getuid ? process.getuid() : null, pid: process.pid, at: Date.now() }) + '\\n')
if (delay === 'never') setInterval(() => undefined, 60_000)
else setTimeout(async () => {
  const { ComfyStub } = await import(${JSON.stringify(stubModuleUrl)})
  await new ComfyStub().start(Number(port))
}, Number(delay))
`
}

export class ComfyLauncher {
  /** The working folder (its name holds a space). */
  readonly folder: string
  readonly program: string
  readonly runsFile: string

  private constructor(folder: string) {
    this.folder = folder
    this.program = join(folder, PROGRAM_NAME)
    this.runsFile = join(folder, 'runs.jsonl')
  }

  /** Writes the fixture working folder and its start program. */
  static create(): ComfyLauncher {
    const launcher = new ComfyLauncher(tmpDir('comfy launcher '))
    const stubUrl = new URL('./comfy-stub.ts', import.meta.url).href
    writeFileAtomicSync(launcher.program, programSource(stubUrl))
    return launcher
  }

  /** The start command as a user would type it: the Node binary with the tsx loader, the program, and its arguments,
   *  each path quoted. */
  startCommand(port: number, delay: StartDelay): string {
    const loader = import.meta.resolve('tsx/esm')
    const delayArg = delay === 'never' ? 'never' : String(delay)
    return `"${process.execPath}" --import "${loader}" "${this.program}" "${this.runsFile}" ${port}  ${delayArg}`
  }

  /** A start command whose program does not exist. */
  missingProgramCommand(port: number): string {
    return `"${join(this.folder, 'no-such-comfyui-binary')}" --port ${port}`
  }

  /** A working folder path that does not exist. */
  missingFolder(): string {
    return join(this.folder, 'no such folder')
  }

  /** Every run recorded so far. */
  runs(): LauncherRun[] {
    if (!existsSync(this.runsFile)) return []
    return readFileSync(this.runsFile, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as LauncherRun)
  }

  /** Kills every process a run recorded. One that already ended is fine; any other failure is reported. */
  killAll(): void {
    for (const run of this.runs()) {
      try {
        process.kill(run.pid, 'SIGKILL')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
      }
    }
  }
}

/** Whether a process is still running. */
export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
    throw error
  }
}

/** A loopback port nothing listens on (bound, then released). */
export async function freeLoopbackPort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

