// Global setup of the gallery layout checks: makes the 1280 x 720 band video from its golden picture with the
// command in goldens/SOURCE.json (once per machine, in the system temporary folder), starts mggl-daemon-entry.ts as
// its own process, then the web UI's Vite dev server on MGGL_WEB_PORT with its daemon routes sent to that daemon. The
// seeding control's origin reaches the checks as MGGL_CONTROL_ORIGIN. Teardown stops both.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { createServer, type ViteDevServer } from 'vite'
import { MGGL_WEB_PORT } from './mggl-web-port'

const WEB = fileURLToPath(new URL('../../../', import.meta.url))
const TURBOLLM = fileURLToPath(new URL('../../../../', import.meta.url))
export const GOLDENS = fileURLToPath(new URL('../../../../../specs/media-generation/gallery/validation/goldens/', import.meta.url))
const DAEMON_START_DEADLINE_MS = 300_000
const READY_PREFIX = 'MGGL_DAEMON '

/** `band-1280x720.mp4`, made by SOURCE.json's ffmpeg command when no copy is cached. */
function bandVideo(): string {
  const recipe = (JSON.parse(readFileSync(join(GOLDENS, 'SOURCE.json'), 'utf8')) as { video: { command: string; from: string } }).video
  const dir = join(tmpdir(), 'turbollm-mggl-fixtures')
  const out = join(dir, 'band-1280x720.mp4')
  if (existsSync(out)) return out
  mkdirSync(dir, { recursive: true })
  const [program, ...args] = recipe.command.split(' ')
  execFileSync(program, ['-y', ...args.map((arg) => (arg === recipe.from ? join(GOLDENS, recipe.from) : arg.endsWith('.mp4') ? out : arg))], { stdio: 'ignore' })
  return out
}

function startDaemon(video: string): Promise<{ child: ChildProcess; origin: string; control: string }> {
  const child = spawn(join(TURBOLLM, 'node_modules', '.bin', 'tsx'), [fileURLToPath(new URL('./mggl-daemon-entry.ts', import.meta.url))], {
    cwd: TURBOLLM,
    env: { ...process.env, MGGL_BAND_VIDEO: video, MGGL_GOLDENS: GOLDENS },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  return new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error('the mggl daemon did not start in time')), DAEMON_START_DEADLINE_MS)
    child.once('exit', (code) => reject(new Error(`the mggl daemon exited with ${code} before it listened`)))
    createInterface({ input: child.stdout as NonNullable<ChildProcess['stdout']> }).on('line', (line) => {
      if (!line.startsWith(READY_PREFIX)) return
      clearTimeout(deadline)
      resolve({ child, ...(JSON.parse(line.slice(READY_PREFIX.length)) as { origin: string; control: string }) })
    })
  })
}

async function startWeb(origin: string): Promise<ViteDevServer> {
  const server = await createServer({
    configFile: join(WEB, 'vite.config.ts'),
    root: WEB,
    logLevel: 'warn',
    server: { host: '127.0.0.1', port: MGGL_WEB_PORT, strictPort: true, proxy: { '/api': { target: origin, ws: true }, '/healthz': origin, '/v1': origin } },
  })
  await server.listen()
  return server
}

export default async function setup(): Promise<() => Promise<void>> {
  const daemon = await startDaemon(bandVideo())
  process.env.MGGL_CONTROL_ORIGIN = daemon.control
  const web = await startWeb(daemon.origin)
  return async () => {
    await web.close()
    daemon.child.stdin?.end()
    daemon.child.kill('SIGTERM')
  }
}
