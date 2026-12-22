// Decodes a stored PNG or JPEG and scales it to the classifier's square input by averaging, composited over white, as
// RGB (MGNB-C-104). Used in the frame worker thread for any picture, and on the calling thread for a picture so small
// that starting a thread costs more than decoding it. Only bare and `node:` imports: the worker loads it by URL.
import { readFileSync } from 'node:fs'
import jpeg from 'jpeg-js'
import { PNG } from 'pngjs'

export interface PictureTask {
  path: string
  mediaType: string
  side: number
  limits: { megapixels: number; memoryMb: number }
}

interface Picture {
  data: Uint8Array
  width: number
  height: number
}

/** The picture at `task.path` as `side` × `side` RGB; throws when it cannot be decoded. */
export function decodePicture(task: PictureTask): Uint8Array {
  const bytes = readFileSync(task.path)
  const picture: Picture =
    task.mediaType === 'image/png'
      ? PNG.sync.read(bytes)
      : jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: task.limits.megapixels, maxMemoryUsageInMB: task.limits.memoryMb })
  return scale(picture, task.side)
}

function scale(picture: Picture, side: number): Uint8Array {
  const out = new Uint8Array(side * side * 3)
  for (let y = 0; y < side; y++) {
    const y0 = Math.floor((y * picture.height) / side)
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * picture.height) / side))
    for (let x = 0; x < side; x++) {
      const x0 = Math.floor((x * picture.width) / side)
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * picture.width) / side))
      out.set(average(picture, x0, x1, y0, y1), (y * side + x) * 3)
    }
  }
  return out
}

function average(picture: Picture, x0: number, x1: number, y0: number, y1: number): number[] {
  const sum = [0, 0, 0]
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const at = (y * picture.width + x) * 4
      const alpha = picture.data[at + 3] / 255
      for (let channel = 0; channel < 3; channel++) sum[channel] += picture.data[at + channel] * alpha + 255 * (1 - alpha)
    }
  }
  const count = (x1 - x0) * (y1 - y0)
  return sum.map((value) => Math.round(value / count))
}
