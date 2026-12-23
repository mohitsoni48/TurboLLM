// Global setup of the media-store-integrity browser checks: writes `video-seek.mp4` with the command in the feature's
// fixtures manifest (once per machine, kept in the system temporary folder), starts msti-daemon-entry.ts as its own
// process, then the web UI's Vite dev server on MSTI_WEB_PORT with its daemon routes sent to that daemon. The daemon's
// origin and data folder reach the checks as MSTI_DAEMON_ORIGIN and MSTI_DATA_DIR. Teardown stops both.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { createServer, type ViteDevServer } from 'vite'
import { MSTI_WEB_PORT } from './msti-web-port'

const WEB = fileURLToPath(new URL('../../../', import.meta.url))
const TURBOLLM = fileURLToPath(new URL('../../../../', import.meta.url))
const MANIFEST = fileURLToPath(new URL('../../../../../specs/media-store-integrity/validation/fixtures/manifest.json', import.meta.url))
const SEEK_VIDEO_MIN_BYTES = 64 * 1024 * 1024
const DAEMON_START_DEADLINE_MS = 120_000
const READY_PREFIX = 'MSTI_DAEMON '

interface SeekVideoRecipe {
  command: string
  file: string
}

/** `video-seek.mp4`, written by the manifest's ffmpeg command when the cached copy is missing or short. */
function seekVideo(): string {
  const recipe = (JSON.parse(readFileSync(MANIFEST, 'utf8')) as { test_time: { seek_video: SeekVideoRecipe } }).test_time.seek_video
  const dir = join(tmpdir(), 'turbollm-msti-fixtures')
  const path = join(dir, recipe.file)
  if (existsSync(path) && statSync(path).size >= SEEK_VIDEO_MIN_BYTES) return path
  mkdirSync(dir, { recursive: true })
  const [program, ...args] = recipe.command.split(' ')
  execFileSync(program, args.map((arg) => (arg === recipe.file ? path : arg)), { stdio: 'ignore' })
  if (statSync(path).size < SEEK_VIDEO_MIN_BYTES) throw new Error(`${recipe.file} is ${statSync(path).size} bytes, under ${SEEK_VIDEO_MIN_BYTES}`)
  return path
}

function startDaemon(seekPath: string): Promise<{ child: ChildProcess; origin: string; dataDir: string }> {
  const child = spawn(join(TURBOLLM, 'node_modules', '.bin', 'tsx'), [fileURLToPath(new URL('./msti-daemon-entry.ts', import.meta.url))], {
    cwd: TURBOLLM,
    env: { ...process.env, MSTI_SEEK_VIDEO: seekPath },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  return new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error('the msti daemon did not start in time')), DAEMON_START_DEADLINE_MS)
    child.once('exit', (code) => reject(new Error(`the msti daemon exited with ${code} before it listened`)))
    createInterface({ input: child.stdout as NonNullable<ChildProcess['stdout']> }).on('line', (line) => {
      if (!line.startsWith(READY_PREFIX)) return
      clearTimeout(deadline)
      const ready = JSON.parse(line.slice(READY_PREFIX.length)) as { origin: string; dataDir: string }
      resolve({ child, ...ready })
    })
  })
}

async function startWeb(origin: string): Promise<ViteDevServer> {
  const server = await createServer({
    configFile: join(WEB, 'vite.config.ts'),
    root: WEB,
    logLevel: 'warn',
    server: {
      host: '127.0.0.1',
      port: MSTI_WEB_PORT,
      strictPort: true,
      proxy: { '/api': { target: origin, ws: true }, '/healthz': origin, '/v1': origin },
    },
  })
  await server.listen()
  return server
}

export default async function setup(): Promise<() => Promise<void>> {
  const daemon = await startDaemon(seekVideo())
  process.env.MSTI_DAEMON_ORIGIN = daemon.origin
  process.env.MSTI_DATA_DIR = daemon.dataDir
  const web = await startWeb(daemon.origin)
  return async () => {
    await web.close()
    daemon.child.stdin?.end()
    daemon.child.kill('SIGTERM')
  }
}
