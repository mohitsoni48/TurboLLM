// The host ffmpeg for the video thumbnail checks (SF-1 accepted: images decode in the daemon's own JS/wasm worker pool,
// videos through the host's ffmpeg when it has one). Finds ffmpeg on PATH, makes `video-red-first.mp4` with the
// manifest's command (fixtures/manifest.json, thumbnail_video), reads the colour at a picture's centre through ffmpeg
// (the thumbnail probe), and hides ffmpeg from a daemon booted inside `withoutFfmpeg` by emptying PATH, restoring it
// afterwards.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { galleryFixtureBytes } from './gallery-vectors'

const RUN_DEADLINE_MS = 60_000

export function hasFfmpeg(): boolean {
  return spawnSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: RUN_DEADLINE_MS }).status === 0
}

/** Writes `video-red-first.mp4` (1280x720, first frame red, then blue) into `dir` and answers its path. */
export function redFirstVideo(dir: string): string {
  const manifest = JSON.parse(galleryFixtureBytes('manifest.json').toString('utf8')) as { thumbnail_video: { command: string } }
  const args = manifest.thumbnail_video.command.split(' ').slice(1)
  const run = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { cwd: dir, encoding: 'utf8', timeout: RUN_DEADLINE_MS })
  assert.equal(run.status, 0, `ffmpeg could not make video-red-first.mp4: ${run.stderr}`)
  return join(dir, 'video-red-first.mp4')
}

/** The RGB colour at the centre of an encoded picture (`bytes`), decoded by ffmpeg. */
export function centreColour(bytes: Uint8Array): [number, number, number] {
  const run = spawnSync(
    'ffmpeg',
    ['-loglevel', 'error', '-i', 'pipe:0', '-vf', 'crop=1:1:iw/2:ih/2', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
    { input: bytes, timeout: RUN_DEADLINE_MS },
  )
  assert.equal(run.status, 0, `ffmpeg could not decode the picture: ${run.stderr?.toString()}`)
  const pixel = run.stdout as Buffer
  assert.equal(pixel.length, 3, `expected one RGB pixel, got ${pixel.length} bytes`)
  return [pixel[0], pixel[1], pixel[2]]
}

/** Runs `body` with PATH emptied, so a daemon booted inside it finds no ffmpeg; PATH is restored afterwards. */
export async function withoutFfmpeg<T>(body: () => Promise<T>): Promise<T> {
  const before = process.env.PATH
  process.env.PATH = ''
  try {
    return await body()
  } finally {
    process.env.PATH = before
  }
}
