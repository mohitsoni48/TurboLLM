// OCR for scanned PDF pages (GitHub #312), run ONLY inside the pdf-text worker thread, like
// pdf-text-extract.ts: bytes in, text out, no network, no filesystem. The language data is
// fetched and cached host-side (pdf-ocr-lang.ts) and handed over as bytes.
//
// tesseract.js-core is the pure WASM build of Tesseract: no native addon, no child process,
// so the cross-platform rule holds and the worker's wall-clock watchdog bounds OCR as well.
import { createRequire } from 'node:module'
import { deflateSync } from 'node:zlib'

/** Largest image (in pixels) handed to OCR: bounds memory on a hostile or huge scan. */
export const OCR_MAX_PIXELS = 25_000_000

/** Decoded pdfjs image: kind 1 = 1-bit grayscale (packed rows), 2 = RGB, 3 = RGBA. */
export interface OcrImage {
  width: number
  height: number
  kind: number
  data: Uint8Array | Uint8ClampedArray
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(buf: Uint8Array): number {
  let r = 0xffffffff
  for (const b of buf) r = CRC_TABLE[(r ^ b) & 255]! ^ (r >>> 8)
  return (r ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

/** Encode a decoded pdfjs image as an 8-bit grayscale PNG (OCR needs no colour, and gray is a
 *  third of the size of RGB). Returns null for a kind this does not understand. */
export function imageToGrayPng(img: OcrImage): Buffer | null {
  const { width, height, kind, data } = img
  if (!(width > 0 && height > 0) || width * height > OCR_MAX_PIXELS) return null
  const stride = width + 1 // filter byte + one byte per pixel
  const raw = Buffer.alloc(stride * height)
  if (kind === 2 || kind === 3) {
    const bpp = kind === 2 ? 3 : 4
    if (data.length < width * height * bpp) return null
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * bpp
        raw[y * stride + 1 + x] = (data[i]! * 299 + data[i + 1]! * 587 + data[i + 2]! * 114) / 1000
      }
    }
  } else if (kind === 1) {
    const rowBytes = (width + 7) >> 3
    if (data.length < rowBytes * height) return null
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const bit = (data[y * rowBytes + (x >> 3)]! >> (7 - (x & 7))) & 1
        raw[y * stride + 1 + x] = bit ? 255 : 0
      }
    }
  } else {
    return null
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 0 // grayscale
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

interface TessApi {
  Init(dataPath: null, lang: string, oem: number, config?: string): number
  SetImageFile(exif: number, angle: number): number
  Recognize(monitor: null): number
  GetUTF8Text(): string
  End(): void
}
interface TessModule {
  FS: { writeFile(path: string, data: Uint8Array): void; unlink(path: string): void }
  TessBaseAPI: new () => TessApi
}

export interface OcrEngine {
  /** OCR one decoded image; null when the image could not be read or recognised. */
  recognize(img: OcrImage): string | null
  dispose(): void
}

/** Load the WASM core and the English model. Returns null when the core or the model cannot
 *  be initialised (a broken install or corrupt language data), never throws. */
export async function createOcrEngine(langData: Uint8Array): Promise<OcrEngine | null> {
  try {
    const req = createRequire(import.meta.url)
    // Prefer the SIMD build; fall back to the plain one on a runtime without WASM SIMD.
    let factory: (opts: object) => Promise<TessModule>
    try {
      factory = req('tesseract.js-core/tesseract-core-simd-lstm.js')
    } catch {
      factory = req('tesseract.js-core/tesseract-core-lstm.js')
    }
    const mod = await factory({})
    mod.FS.writeFile('./eng.traineddata', langData)
    const api = new mod.TessBaseAPI()
    // OEM 1 = LSTM only, which is what the _fast model and the -lstm core support.
    if (api.Init(null, 'eng', 1) !== 0) return null
    return {
      recognize(img) {
        const png = imageToGrayPng(img)
        if (!png) return null
        try {
          mod.FS.writeFile('/input', png)
          if (api.SetImageFile(1, 0) !== 0) return null
          api.Recognize(null)
          return api.GetUTF8Text().trim()
        } catch {
          return null
        }
      },
      dispose() {
        try {
          api.End()
        } catch {
          /* already gone */
        }
      },
    }
  } catch {
    return null
  }
}
