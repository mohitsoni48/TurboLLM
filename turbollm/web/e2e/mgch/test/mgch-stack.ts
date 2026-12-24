// Global setup of the media-generation/chat browser checks: writes the test-time videos the feature's fixtures manifest
// describes (`output-2s.mp4`, `output-portrait-2s.mp4`), starts the local https fixture server that answers
// `https://example.com/cat.png` through Chrome's host mapping, starts mgch-daemon-entry.ts as its own process, then the
// web UI's Vite dev server on MGCH_WEB_PORT with its daemon routes sent to that daemon. The daemon's origin and
// model-script control address reach the checks as MGCH_DAEMON_ORIGIN and MGCH_CONTROL_URL. Teardown stops all three.
//
// The checks' "Details route control" (checks.md, Harness) sits here, in the dev server in front of its proxy to the
// daemon, not inside the daemon: the daemon's Hono app has no seam to put a handler in front of one route. It bends
// only the next Details read after it is armed, with the answers of the approved vectors, so the real web client
// still makes and reads the request.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createServer as createHttpsServer, type Server } from 'node:https'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { createServer, type Plugin, type ViteDevServer } from 'vite'
import { DETAILS_CONTROL_PATH, type DetailsRouteAnswer, isDetailsRouteAnswer } from './mgch-details-control'
import { MGCH_HTTPS_FIXTURE_PORT, MGCH_MAPPED_HOST, MGCH_WEB_PORT } from './mgch-ports'

const WEB = fileURLToPath(new URL('../../../', import.meta.url))
const TURBOLLM = fileURLToPath(new URL('../../../../', import.meta.url))
const SPECS = fileURLToPath(new URL('../../../../../specs/', import.meta.url))
const CHAT_VECTORS = join(SPECS, 'media-generation', 'chat', 'validation', 'vectors')
const PARENT_FIXTURES = join(SPECS, 'media-generation', 'validation', 'fixtures')
const FIXTURE_DIR = join(tmpdir(), 'turbollm-mgch-fixtures')
const DAEMON_START_DEADLINE_MS = 180_000
const READY_PREFIX = 'MGCH_DAEMON '
const DETAILS_READ = /^\/api\/v1\/conversations\/[^/]+\/messages\/[^/]+\/parts\/[^/]+\/details(?:\?|$)/

/** The test-time videos of the fixtures manifest (`generated_at_test_time`), written with the host's H.264 encoder. */
const TEST_TIME_VIDEOS: Record<string, string[]> = {
  // 64x36, 2 s, first frame solid red, later frames solid blue.
  'output-2s.mp4': ['-f', 'lavfi', '-i', 'color=c=blue:s=64x36:r=25:d=2', '-vf', "drawbox=c=red:t=fill:enable='eq(n,0)'"],
  // 480x832, 2 s, every frame solid magenta.
  'output-portrait-2s.mp4': ['-f', 'lavfi', '-i', 'color=c=magenta:s=480x832:r=25:d=2'],
}

function writeTestTimeVideos(): void {
  mkdirSync(FIXTURE_DIR, { recursive: true })
  for (const [file, source] of Object.entries(TEST_TIME_VIDEOS)) {
    const path = join(FIXTURE_DIR, file)
    if (existsSync(path)) continue
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...source, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', path])
  }
}

/** A self-signed certificate for the mapped host; Chrome runs with certificate errors ignored. */
function fixtureCertificate(): { key: Buffer; cert: Buffer } {
  const key = join(FIXTURE_DIR, 'example-key.pem')
  const cert = join(FIXTURE_DIR, 'example-cert.pem')
  if (!existsSync(key) || !existsSync(cert)) {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '30', '-subj', `/CN=${MGCH_MAPPED_HOST}`, '-addext', `subjectAltName=DNS:${MGCH_MAPPED_HOST}`], { stdio: 'ignore' })
  }
  return { key: readFileSync(key), cert: readFileSync(cert) }
}

/** `https://example.com/cat.png` answers the parent's 4 by 4 PNG; every other path answers 404. */
async function startHttpsFixture(): Promise<Server> {
  const catPng = readFileSync(join(PARENT_FIXTURES, 'input-4x4.png'))
  const server = createHttpsServer(fixtureCertificate(), (req, res) => {
    if (req.method === 'GET' && req.url === '/cat.png') {
      res.writeHead(200, { 'content-type': 'image/png', 'content-length': catPng.length, 'cache-control': 'no-store' })
      res.end(catPng)
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(MGCH_HTTPS_FIXTURE_PORT, '127.0.0.1', resolve))
  return server
}

function startDaemon(): Promise<{ child: ChildProcess; origin: string; controlUrl: string }> {
  const child = spawn(join(TURBOLLM, 'node_modules', '.bin', 'tsx'), [fileURLToPath(new URL('./mgch-daemon-entry.ts', import.meta.url))], {
    cwd: TURBOLLM,
    env: { ...process.env, MGCH_FIXTURE_DIR: FIXTURE_DIR },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  return new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error('the mgch daemon did not start in time')), DAEMON_START_DEADLINE_MS)
    child.once('exit', (code) => reject(new Error(`the mgch daemon exited with ${code} before it listened`)))
    createInterface({ input: child.stdout as NonNullable<ChildProcess['stdout']> }).on('line', (line) => {
      if (!line.startsWith(READY_PREFIX)) return
      clearTimeout(deadline)
      resolve({ child, ...(JSON.parse(line.slice(READY_PREFIX.length)) as { origin: string; controlUrl: string }) })
    })
  })
}

interface VectorAnswer {
  status?: number
  body?: unknown
  no_answer?: boolean
}

/** Each control answer is the answer of an approved `mgch_details_answer` case, never one written here. */
const ANSWER_CASES: Record<DetailsRouteAnswer, string> = { error_500: 'da-004', flat_summary: 'da-003', no_answer: 'da-006' }

function vectorAnswers(): Record<DetailsRouteAnswer, VectorAnswer> {
  const file = JSON.parse(readFileSync(join(CHAT_VECTORS, 'mgch_details_answer.json'), 'utf8')) as { cases: { id: string; input: { answer: VectorAnswer } }[] }
  const byId = new Map(file.cases.map((entry) => [entry.id, entry.input.answer]))
  const answers = {} as Record<DetailsRouteAnswer, VectorAnswer>
  for (const [name, id] of Object.entries(ANSWER_CASES) as [DetailsRouteAnswer, string][]) {
    const answer = byId.get(id)
    if (!answer) throw new Error(`mgch_details_answer has no case ${id}`)
    answers[name] = answer
  }
  return answers
}

/** The Details route control: `POST DETAILS_CONTROL_PATH {next}` bends the next Details read only. */
function detailsRouteControl(): Plugin {
  const answers = vectorAnswers()
  let armed: DetailsRouteAnswer | null = null
  return {
    name: 'mgch-details-route-control',
    configureServer(server) {
      server.middlewares.use((req: IncomingMessage, res: ServerResponse, pass: () => void) => {
        if (req.method === 'POST' && req.url === DETAILS_CONTROL_PATH) {
          void armFrom(req, res).then((next) => {
            armed = next
          })
          return
        }
        if (req.method !== 'GET' || armed === null || !DETAILS_READ.test(req.url ?? '')) return pass()
        const answer = answers[armed]
        armed = null
        if (answer.no_answer) return
        res.writeHead(answer.status ?? 200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(answer.body))
      })
    },
  }
}

async function armFrom(req: IncomingMessage, res: ServerResponse): Promise<DetailsRouteAnswer | null> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  const next = (JSON.parse(Buffer.concat(chunks).toString('utf8')) as { next?: unknown }).next
  if (!isDetailsRouteAnswer(next)) {
    res.writeHead(400, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: `unknown Details route answer ${String(next)}` }))
    return null
  }
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ armed: next }))
  return next
}

async function startWeb(origin: string): Promise<ViteDevServer> {
  const server = await createServer({
    configFile: join(WEB, 'vite.config.ts'),
    root: WEB,
    logLevel: 'warn',
    plugins: [detailsRouteControl()],
    server: {
      host: '127.0.0.1',
      port: MGCH_WEB_PORT,
      strictPort: true,
      proxy: { '/api': { target: origin, ws: true }, '/healthz': origin, '/v1': origin },
    },
  })
  await server.listen()
  return server
}

export default async function setup(): Promise<() => Promise<void>> {
  writeTestTimeVideos()
  const httpsFixture = await startHttpsFixture()
  const daemon = await startDaemon()
  process.env.MGCH_DAEMON_ORIGIN = daemon.origin
  process.env.MGCH_CONTROL_URL = daemon.controlUrl
  const web = await startWeb(daemon.origin)
  return async () => {
    await web.close()
    daemon.child.stdin?.end()
    daemon.child.kill('SIGTERM')
    httpsFixture.closeAllConnections()
    await new Promise<void>((resolve) => httpsFixture.close(() => resolve()))
  }
}
