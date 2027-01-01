// Makes a thumbnail from a stored file (MGGL-C-004, MGGL-C-102, SF-1): a PNG or JPEG is decoded in a worker thread,
// after its pixel count is checked from its header; a video's first frame, and any other picture type, is read through
// the host's ffmpeg, found on PATH when a thumbnail first needs it (SF-16). Without ffmpeg those are unavailable. The
// stored file is only read. At most two thumbnails are made at once.
import { accessSync, constants } from 'node:fs'
import { delimiter, join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { tetheredExecFile } from '../../../util/tether'
import { imageDimensions } from '../../store/image-dimensions'
import { GALLERY_VALUES } from '../domain/gallery-values'
import { type PictureSize, thumbSize } from '../domain/thumb-size'
import { Slots } from './slots'
import { readHeader } from './file-header'

export type MediaKind = 'image' | 'video'

/** The seam tests replace (plan section 5, `BootOptions.media.gallery.thumbnailMaker`). */
export interface ThumbnailMaker {
  makeThumbnail(file: string, kind: MediaKind, facts?: ThumbnailFacts): Promise<Uint8Array | 'unavailable'>
}

/** What the record says of the file, so a video's frame is scaled to the right size. */
export interface ThumbnailFacts {
  mediaType: string
  width: number | null
  height: number | null
}

const WORKER_EXT = import.meta.url.endsWith('.ts') ? '.ts' : '.js'
const WORKER_URL = new URL(`./thumbnail-worker${WORKER_EXT}`, import.meta.url)
const RUN_DEADLINE_MS = 30_000
const MAX_AT_ONCE = 2
const DECODED_BY_WORKER = new Set(['image/png', 'image/jpeg'])

export class DefaultThumbnailMaker implements ThumbnailMaker {
  private readonly slots = new Slots(MAX_AT_ONCE)
  /** ffmpeg's path once looked up; null when PATH has none. */
  private ffmpeg: { path: string | null } | null = null

  async makeThumbnail(file: string, kind: MediaKind, facts?: ThumbnailFacts): Promise<Uint8Array | 'unavailable'> {
    const mediaType = facts?.mediaType ?? (kind === 'video' ? 'video/mp4' : 'image/png')
    return this.slots.run(async () => {
      if (kind === 'image' && DECODED_BY_WORKER.has(mediaType)) return this.fromPicture(file, mediaType)
      return this.fromFfmpeg(file, facts)
    })
  }

  private async fromPicture(file: string, mediaType: string): Promise<Uint8Array | 'unavailable'> {
    const size = await imageDimensions(mediaType, (offset, length) => readHeader(file, offset, length))
    if (!size || size.width < 1 || size.height < 1 || size.width * size.height > GALLERY_VALUES.thumbMaxSourcePixels) return 'unavailable'
    return runWorker({ source: { kind: 'file', path: file, mediaType }, target: thumbSize(size), limits: LIMITS })
  }

  private async fromFfmpeg(file: string, facts?: ThumbnailFacts): Promise<Uint8Array | 'unavailable'> {
    const ffmpeg = this.ffmpegPath()
    if (!ffmpeg || !facts?.width || !facts.height) return 'unavailable'
    const target = thumbSize({ width: facts.width, height: facts.height })
    const rgb = await firstFrame(ffmpeg, file, target)
    if (!rgb) return 'unavailable'
    return runWorker({ source: { kind: 'rgb', data: rgb, width: target.width, height: target.height }, target, limits: LIMITS })
  }

  private ffmpegPath(): string | null {
    this.ffmpeg ??= { path: findOnPath(process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg') }
    return this.ffmpeg.path
  }
}

const LIMITS = { megapixels: GALLERY_VALUES.thumbMaxSourcePixels / 1_000_000, memoryMb: 1024 }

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

/** Runs ffmpeg tied to the daemon, so it cannot outlive it; past the deadline its whole group is killed. */
const runFfmpeg = tetheredExecFile({ kind: 'extract' })

/** The first frame of `file` as raw RGB at `target`, through ffmpeg; null when ffmpeg cannot read it. */
async function firstFrame(ffmpeg: string, file: string, target: PictureSize): Promise<Uint8Array | null> {
  const expected = target.width * target.height * 3
  const args = ['-v', 'error', '-i', file, '-frames:v', '1', '-vf', `scale=${target.width}:${target.height}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']
  // latin1 maps each byte to one character, so the raw frame survives the text-shaped result unchanged.
  const frame = await runFfmpeg(ffmpeg, args, { timeout: RUN_DEADLINE_MS, killSignal: 'SIGKILL', maxBuffer: expected, encoding: 'latin1' }).then(
    ({ stdout }) => Buffer.from(stdout, 'latin1'),
    () => null,
  )
  return frame && frame.length === expected ? new Uint8Array(frame) : null
}

interface WorkerTask {
  source: { kind: 'file'; path: string; mediaType: string } | { kind: 'rgb'; data: Uint8Array; width: number; height: number }
  target: PictureSize
  limits: { megapixels: number; memoryMb: number }
}

/** Runs one thumbnail in a worker thread, terminated past the deadline; `unavailable` on any failure. */
function runWorker(task: WorkerTask): Promise<Uint8Array | 'unavailable'> {
  return new Promise((resolve) => {
    const worker = new Worker(WORKER_URL, { workerData: task })
    const timer = setTimeout(() => void worker.terminate(), RUN_DEADLINE_MS)
    const finish = (answer: Uint8Array | 'unavailable') => {
      clearTimeout(timer)
      resolve(answer)
    }
    worker.once('message', (message: { jpeg?: Uint8Array }) => finish(message.jpeg instanceof Uint8Array ? message.jpeg : 'unavailable'))
    worker.once('error', () => finish('unavailable'))
    worker.once('exit', () => finish('unavailable'))
  })
}
