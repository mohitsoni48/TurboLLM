// The daemon of the media-generation/chat browser checks, run by mgch-stack.ts as its own process with tsx: the chat
// media rig of the daemon checks (chat-media-rig.ts), so the chat model is model-script behind the stand-in engine and
// the media backend is test-backend, scripted by the job's prompt the way comfy-stub is configured per check:
//   - an image job whose prompt holds "portrait" outputs `output-portrait-832x1216.png`, any other image job
//     `output-landscape-1216x832.png` (both solid magenta);
//   - a video job whose prompt holds "portrait" outputs the test-time `output-portrait-2s.mp4`, any other video job
//     `output-2s.mp4` (both in MGCH_FIXTURE_DIR).
// A small control server scripts model-script's next reply: `POST /script {steps}` (model-script.ts `ScriptStep[]`).
// It prints one line `MGCH_DAEMON {"origin", "dataDir", "controlUrl"}` once it listens, and stops on SIGTERM or when
// stdin closes.
import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { mock, type TestContext } from 'node:test'
import { ChatMediaRig } from '../../../../src/chat/media/test/test-support/chat-media-rig'
import { chatFixtureBytes } from '../../../../src/chat/media/test/test-support/chat-vectors'
import type { ScriptStep } from '../../../../src/chat/media/test/test-support/model-script'
import type { BackendInputs, BackendJob, RenderScript, TestBackend } from '../../../../src/media/test/test-support/test-backend'

const READY_PREFIX = 'MGCH_DAEMON '

/** The rig is written for node:test; this process stands in for one test's lifetime (its mocks and `after` hooks). */
class ProcessLifetime {
  readonly mock = mock
  private readonly endHooks: (() => unknown)[] = []

  after(hook: () => unknown): void {
    this.endHooks.push(hook)
  }

  async end(): Promise<void> {
    for (const hook of this.endHooks.reverse()) await hook()
    mock.restoreAll()
  }
}

interface TestTimeVideos {
  portrait: Uint8Array
  landscape: Uint8Array
}

function testTimeVideos(): TestTimeVideos {
  const dir = process.env.MGCH_FIXTURE_DIR
  if (!dir) throw new Error('MGCH_FIXTURE_DIR names no folder')
  return { portrait: readFileSync(join(dir, 'output-portrait-2s.mp4')), landscape: readFileSync(join(dir, 'output-2s.mp4')) }
}

function outputsByPrompt(job: BackendJob, videos: TestTimeVideos): Partial<RenderScript> {
  const portrait = String(job.resolved.prompt ?? '').includes('portrait')
  if (job.mode === 'text_to_video' || job.mode === 'image_to_video') {
    return { outputs: [{ name: 'ComfyUI_00001_.mp4', declaredType: 'video/mp4', bytes: portrait ? videos.portrait : videos.landscape }] }
  }
  const image = portrait ? 'output-portrait-832x1216.png' : 'output-landscape-1216x832.png'
  return { outputs: [{ name: 'ComfyUI_00001_.png', declaredType: 'image/png', bytes: chatFixtureBytes(image) }] }
}

function scriptOutputsByPrompt(backend: TestBackend, videos: TestTimeVideos): void {
  const accept = backend.accept.bind(backend)
  mock.method(backend, 'accept', (job: BackendJob, inputs: BackendInputs, workflow: unknown) => {
    backend.next(outputsByPrompt(job, videos))
    return accept(job, inputs, workflow)
  })
}

async function startControl(rig: ChatMediaRig): Promise<Server> {
  const server = createServer((req, res) => {
    void answerControl(rig, req, res).catch((error: unknown) => {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: String(error) }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return server
}

async function answerControl(rig: ChatMediaRig, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'POST' || req.url !== '/script') {
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{}')
    return
  }
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  const { steps } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { steps: ScriptStep[] }
  rig.script.next(...steps)
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ pendingScripts: rig.script.pendingScripts() }))
}

async function main(): Promise<void> {
  const videos = testTimeVideos()
  const lifetime = new ProcessLifetime()
  const rig = await ChatMediaRig.boot(lifetime as unknown as TestContext, {
    criterion: 'mgch browser checks',
    // A returning user's install: the onboarding wizard would otherwise stand in front of every screen.
    configure: (config) => {
      config.onboarding = { status: 'completed', profile: null, completedAt: Date.now(), everLoadedModel: true }
    },
  })
  scriptOutputsByPrompt(rig.backend, videos)
  const control = await startControl(rig)
  let stopping = false
  const stop = async () => {
    if (stopping) return
    stopping = true
    control.closeAllConnections()
    control.close()
    await lifetime.end()
    process.exit(0)
  }
  process.once('SIGTERM', () => void stop())
  process.stdin.once('end', () => void stop())
  process.stdin.resume()
  const controlUrl = `http://127.0.0.1:${(control.address() as AddressInfo).port}`
  process.stdout.write(`${READY_PREFIX}${JSON.stringify({ origin: rig.origin, dataDir: rig.daemon.dataDir, controlUrl })}\n`)
}

await main()
