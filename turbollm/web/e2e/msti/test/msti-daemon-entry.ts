// The daemon of the media-store-integrity browser checks, run by msti-stack.ts as its own process with tsx: the
// media daemon of the daemon checks (media-daemon.ts), with test-backend as the media backend, scripted by the job's
// prompt the way comfy-stub is configured per check:
//   - a video job whose prompt holds "seek" outputs `video-seek.mp4` (its path in MSTI_SEEK_VIDEO);
//   - any other video job outputs media-generation/api's `video-with-metadata.mp4`;
//   - an image job whose prompt holds "two" outputs `output-with-metadata.png` and `output-second.png`;
//   - any other image job outputs `output-with-metadata.png`.
// It prints one line `MSTI_DAEMON {"origin", "dataDir"}` once it listens, and stops on SIGTERM or when stdin closes.
import { readFileSync } from 'node:fs'
import { apiVideoBytes } from '../../../../src/media/test/integrity/test-support/msti-fixtures'
import { bootMediaDaemon } from '../../../../src/media/test/test-support/media-daemon'
import { type BackendInputs, type BackendJob, type RenderScript, TestBackend } from '../../../../src/media/test/test-support/test-backend'
import { fixtureBytes } from '../../../../src/media/test/test-support/vectors'

const READY_PREFIX = 'MSTI_DAEMON '

class PromptScriptedBackend extends TestBackend {
  constructor(private readonly seekVideo: Uint8Array) {
    super()
    this.sharesGpuWithChat = false
  }

  override accept(job: BackendJob, inputs: BackendInputs, workflow: unknown): Promise<void> {
    this.next(this.scriptFor(job))
    return super.accept(job, inputs, workflow)
  }

  private scriptFor(job: BackendJob): Partial<RenderScript> {
    const prompt = String(job.resolved.prompt ?? '')
    if (job.mode === 'text_to_video' || job.mode === 'image_to_video') {
      const seek = prompt.includes('seek')
      const bytes = seek ? this.seekVideo : apiVideoBytes()
      return { outputs: [{ name: 'ComfyUI_00001_.mp4', declaredType: 'video/mp4', bytes }] }
    }
    const first = { name: 'ComfyUI_00001_.png', declaredType: 'image/png', bytes: fixtureBytes('output-with-metadata.png') }
    if (!prompt.includes('two')) return { outputs: [first] }
    return { outputs: [first, { name: 'ComfyUI_00002_.png', declaredType: 'image/png', bytes: fixtureBytes('output-second.png') }] }
  }
}

async function main(): Promise<void> {
  const seekPath = process.env.MSTI_SEEK_VIDEO
  if (!seekPath) throw new Error('MSTI_SEEK_VIDEO names no file')
  const daemon = await bootMediaDaemon({
    backends: { test: new PromptScriptedBackend(readFileSync(seekPath)) },
    sharesGpu: false,
    // A returning user's install: the onboarding wizard would otherwise stand in front of every screen.
    configure: (config) => {
      config.onboarding = { status: 'completed', profile: null, completedAt: Date.now(), everLoadedModel: true }
    },
  })
  let stopping = false
  const stop = async () => {
    if (stopping) return
    stopping = true
    await daemon.stop()
    process.exit(0)
  }
  process.once('SIGTERM', () => void stop())
  process.stdin.once('end', () => void stop())
  process.stdin.resume()
  process.stdout.write(`${READY_PREFIX}${JSON.stringify({ origin: daemon.origin, dataDir: daemon.dataDir })}\n`)
}

await main()
