// Entry point of the gallery's thumbnail worker thread (thumbnail-maker.ts runs one per thumbnail, off the daemon's
// main thread, SF-1): decodes a PNG or JPEG whose pixel count the caller already checked from its header, or takes the
// raw RGB of a video's first frame from ffmpeg, scales it down to the target size by averaging, and encodes a JPEG
// with no metadata (MGGL-C-004.5). Posts `{ jpeg }` or `{ failed: true }`. Only bare and `node:` imports here: a
// spawned worker gets no loader hook, so it must not import a sibling source module.
import { readFileSync } from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'

interface Task {
  source: { kind: 'file'; path: string; mediaType: string } | { kind: 'rgb'; data: Uint8Array; width: number; height: number }
  target: { width: number; height: number }
  /** The decode limits (`maxResolutionInMP`, `maxMemoryUsageInMB`), a second guard after the header check. */
  limits: { megapixels: number; memoryMb: number }
}

interface Picture {
  data: Uint8Array
  width: number
  height: number
  /** Bytes per pixel: 4 for RGBA, 3 for RGB. */
  channels: 3 | 4
}

const JPEG_QUALITY = 80

function decode(task: Task): Picture {
  const source = task.source
  if (source.kind === 'rgb') return { data: source.data, width: source.width, height: source.height, channels: 3 }
  const bytes = readFileSync(source.path)
  if (source.mediaType === 'image/png') {
    const png = PNG.sync.read(bytes)
    return { data: png.data, width: png.width, height: png.height, channels: 4 }
  }
  const image = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: task.limits.megapixels, maxMemoryUsageInMB: task.limits.memoryMb })
  return { data: image.data, width: image.width, height: image.height, channels: 4 }
}

/** Box-filter downscale to `target`, composited over white, as RGBA for the encoder. */
function scale(picture: Picture, target: { width: number; height: number }): Uint8Array {
  const out = new Uint8Array(target.width * target.height * 4)
  const xRatio = picture.width / target.width
  const yRatio = picture.height / target.height
  for (let y = 0; y < target.height; y++) {
    const y0 = Math.floor(y * yRatio)
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * yRatio))
    for (let x = 0; x < target.width; x++) {
      const x0 = Math.floor(x * xRatio)
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * xRatio))
      writePixel(out, (y * target.width + x) * 4, average(picture, x0, x1, y0, y1))
    }
  }
  return out
}

function average(picture: Picture, x0: number, x1: number, y0: number, y1: number): [number, number, number] {
  let r = 0
  let g = 0
  let b = 0
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const at = (y * picture.width + x) * picture.channels
      const alpha = picture.channels === 4 ? picture.data[at + 3] / 255 : 1
      r += picture.data[at] * alpha + 255 * (1 - alpha)
      g += picture.data[at + 1] * alpha + 255 * (1 - alpha)
      b += picture.data[at + 2] * alpha + 255 * (1 - alpha)
    }
  }
  const count = (x1 - x0) * (y1 - y0)
  return [r / count, g / count, b / count]
}

function writePixel(out: Uint8Array, at: number, [r, g, b]: [number, number, number]): void {
  out[at] = Math.round(r)
  out[at + 1] = Math.round(g)
  out[at + 2] = Math.round(b)
  out[at + 3] = 255
}

function run(task: Task): Uint8Array {
  const picture = decode(task)
  const rgba = scale(picture, task.target)
  // A copy of its own: the encoder's Buffer may sit in Node's shared pool, which cannot be transferred.
  return new Uint8Array(jpeg.encode({ data: rgba, width: task.target.width, height: task.target.height }, JPEG_QUALITY).data)
}

if (!parentPort) throw new Error('thumbnail-worker.ts must be run as a worker_threads Worker, not imported.')
try {
  const encoded = run(workerData as Task)
  parentPort.postMessage({ jpeg: encoded }, [encoded.buffer as ArrayBuffer])
} catch (error) {
  // An undecodable file is the expected failure here; the caller records it once as unavailable (MGGL-C-004.4).
  parentPort.postMessage({ failed: true, reason: error instanceof Error ? error.message : String(error) })
}
