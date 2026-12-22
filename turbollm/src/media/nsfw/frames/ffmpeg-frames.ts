// Video frames, and pictures other than PNG and JPEG, through the host's ffmpeg (MGNB-C-104; SF-4): one pass counts a
// video's frames, a second takes the sampled ones as raw RGB at the model's input size. ffmpeg is found on PATH when
// first needed; without it every such frame is undecodable. Each run is tied to the daemon and killed at its deadline
// or when judging is abandoned.
import { accessSync, constants } from 'node:fs'
import { delimiter, join } from 'node:path'
import { tetheredExecFile } from '../../../util/tether'

const RUN_DEADLINE_MS = 30_000
/** Frames past this are not counted: a longer video is judged on the frames up to here. */
const MAX_COUNTED_FRAMES = 200_000

const runFfmpeg = tetheredExecFile({ kind: 'extract' })

export class FfmpegFrames {
  /** ffmpeg's path once looked up; null when PATH has none. */
  private found: { path: string | null } | null = null

  /** How many video frames `file` holds, or null when ffmpeg is missing or cannot read it. */
  async frameCount(file: string, signal: AbortSignal): Promise<number | null> {
    const ffmpeg = this.path()
    if (!ffmpeg) return null
    // Each frame scaled to 2 × 2 grey pixels is 4 bytes, so the output's length counts the frames cheaply.
    const args = ['-v', 'error', '-i', file, '-map', '0:v:0', '-vf', 'scale=2:2', '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1']
    const out = await run(ffmpeg, args, MAX_COUNTED_FRAMES * 4, signal)
    return out === null ? null : Math.floor(out.length / 4)
  }

  /** The frames at `indices` (ascending) as `side` × `side` RGB, null where one could not be read. */
  async frames(file: string, indices: readonly number[], side: number, signal: AbortSignal): Promise<(Uint8Array | null)[]> {
    const ffmpeg = this.path()
    const size = side * side * 3
    if (!ffmpeg || indices.length === 0) return indices.map(() => null)
    const select = indices.map((index) => `eq(n\\,${index})`).join('+')
    const args = ['-v', 'error', '-i', file, '-map', '0:v:0', '-vf', `select='${select}',scale=${side}:${side}`, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']
    const out = await run(ffmpeg, args, size * indices.length, signal)
    return indices.map((_, at) => (out && out.length >= (at + 1) * size ? new Uint8Array(out.subarray(at * size, (at + 1) * size)) : null))
  }

  private path(): string | null {
    this.found ??= { path: findOnPath(process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg') }
    return this.found.path
  }
}

/** ffmpeg's raw output, or null when it failed, was abandoned or passed its deadline. */
async function run(ffmpeg: string, args: string[], maxBytes: number, signal: AbortSignal): Promise<Buffer | null> {
  // latin1 maps each byte to one character, so the raw frames survive the text-shaped result unchanged.
  const options = { timeout: RUN_DEADLINE_MS, killSignal: 'SIGKILL' as const, maxBuffer: maxBytes, encoding: 'latin1' as const, signal }
  return runFfmpeg(ffmpeg, args, options).then(
    ({ stdout }) => Buffer.from(stdout, 'latin1'),
    () => null,
  )
}

/** The first executable named `name` in a PATH folder, or null. */
function findOnPath(name: string): string | null {
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const candidate = join(dir, name)
    try {
      accessSync(candidate, constants.X_OK)
      return candidate
    } catch (error) {
      if (!isMissing(error)) throw error
    }
  }
  return null
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code
  return code === 'ENOENT' || code === 'EACCES' || code === 'ENOTDIR'
}
