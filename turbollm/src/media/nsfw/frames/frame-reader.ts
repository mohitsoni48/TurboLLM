// The frames an item is judged on (MGNB-C-104, MGNB-C-007.3; plan section 2): a PNG or JPEG is decoded in a worker
// thread after its pixel count is checked from its header (one of at most SMALL_PICTURE_PIXELS on this thread, which
// costs less than starting a thread); a video is judged on its sampled frames and any other
// picture on its first frame, both through ffmpeg (SF-4). Every frame is scaled to the model's square input. A frame
// that cannot be decoded is null. The stored file is only read.
import { closeSync, openSync, readSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { Worker } from 'node:worker_threads'
import { mediaKind } from '../../domain/content-type'
import { imageDimensions } from '../../store/image-dimensions'
import { sampledIndices } from '../domain/frame-sampling'
import { NSFW_VALUES } from '../domain/nsfw-values'
import type { RgbFrame } from '../classifier/classifier-runtime'
import { FfmpegFrames } from './ffmpeg-frames'
import { decodePicture, type PictureTask } from './nsfw-picture-decode'

/** The seam the judge worker reads frames through. */
export interface FrameReader {
  read(path: string, mediaType: string, side: number, signal: AbortSignal): Promise<(RgbFrame | null)[]>
}

const WORKER_EXT = import.meta.url.endsWith('.ts') ? '.ts' : '.js'
const WORKER_URL = new URL(`./nsfw-frame-worker${WORKER_EXT}`, import.meta.url)
const DECODED_BY_WORKER = new Set(['image/png', 'image/jpeg'])
/** The largest picture decoded, as the gallery's thumbnails allow (64 megapixels). */
const MAX_SOURCE_PIXELS = 64 * 1024 * 1024
const LIMITS = { megapixels: MAX_SOURCE_PIXELS / 1_000_000, memoryMb: 1024 }
/** The bytes read at once for a picture's header. */
const HEAD_BYTES = 64 * 1024
/** A picture this small (a 256 × 256 thumbnail) decodes in well under a millisecond. */
const SMALL_PICTURE_PIXELS = 256 * 256

export class DefaultFrameReader implements FrameReader {
  private readonly ffmpeg = new FfmpegFrames()

  /** `sampleFrames`: frames judged per video (the tuning tool measures other counts). */
  constructor(private readonly sampleFrames: number = NSFW_VALUES.sampleFrames) {}

  async read(path: string, mediaType: string, side: number, signal: AbortSignal): Promise<(RgbFrame | null)[]> {
    if (mediaKind(mediaType) === 'video') return this.videoFrames(path, side, signal)
    if (DECODED_BY_WORKER.has(mediaType)) return [await pictureFrame(path, mediaType, side, signal)]
    const [first] = await this.ffmpeg.frames(path, [0], side, signal)
    return [first ? rgb(first, side) : null]
  }

  private async videoFrames(path: string, side: number, signal: AbortSignal): Promise<(RgbFrame | null)[]> {
    const count = await this.ffmpeg.frameCount(path, signal)
    if (count === null || count === 0) return [null]
    const frames = await this.ffmpeg.frames(path, sampledIndices(count, this.sampleFrames), side, signal)
    return frames.map((frame) => (frame ? rgb(frame, side) : null))
  }
}

function rgb(data: Uint8Array, side: number): RgbFrame {
  return { width: side, height: side, data }
}

async function pictureFrame(path: string, mediaType: string, side: number, signal: AbortSignal): Promise<RgbFrame | null> {
  // The header is nearly always within the file's first block: read at once, the rest only when a reader goes past it.
  const head = readHead(path)
  const size = await imageDimensions(mediaType, (offset, length) =>
    offset + length <= head.length || head.length < HEAD_BYTES ? Promise.resolve(head.subarray(offset, offset + length)) : readBytes(path, offset, length),
  )
  const pixels = size ? size.width * size.height : 0
  if (pixels < 1 || pixels > MAX_SOURCE_PIXELS) return null
  const task = { path, mediaType, side, limits: LIMITS }
  return pixels <= SMALL_PICTURE_PIXELS ? decodeHere(task) : decodeInWorker(task, signal)
}

function decodeHere(task: PictureTask): RgbFrame | null {
  try {
    return { width: task.side, height: task.side, data: decodePicture(task) }
  } catch {
    // A file that cannot be decoded is the expected failure: it is judged as an undecodable frame, and the verdict's
    // log line says so (no second line about the same item).
    return null
  }
}

/** The first HEAD_BYTES of the file (fewer when it is shorter): one small read from the page cache. */
function readHead(path: string): Buffer {
  const fd = openSync(path, 'r')
  try {
    const buffer = Buffer.alloc(HEAD_BYTES)
    return buffer.subarray(0, readSync(fd, buffer, 0, HEAD_BYTES, 0))
  } finally {
    closeSync(fd)
  }
}

async function readBytes(path: string, offset: number, length: number): Promise<Uint8Array> {
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, offset)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

/** Decodes one picture in a worker thread, terminated when judging is abandoned; null on any failure. */
function decodeInWorker(task: PictureTask, signal: AbortSignal): Promise<RgbFrame | null> {
  return new Promise((resolve) => {
    const worker = new Worker(WORKER_URL, { workerData: task })
    const abandon = () => void worker.terminate()
    signal.addEventListener('abort', abandon, { once: true })
    const finish = (frame: RgbFrame | null) => {
      signal.removeEventListener('abort', abandon)
      resolve(frame)
    }
    worker.once('message', (message: { frame?: RgbFrame }) => finish(message.frame?.data instanceof Uint8Array ? message.frame : null))
    worker.once('error', () => finish(null))
    worker.once('exit', () => finish(null))
  })
}
