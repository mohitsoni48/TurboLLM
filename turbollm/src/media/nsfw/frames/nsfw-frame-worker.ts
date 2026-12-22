// Entry point of the NSFW judge's picture decoder thread (frame-reader.ts runs one per PNG or JPEG worth a thread, off
// the daemon's main thread). Posts `{ frame }` or `{ failed: true }`. The decoder is loaded by its real file URL: a
// spawned worker resolves no extensionless sibling import (see tools/run-code-worker.ts).
import { parentPort, workerData } from 'node:worker_threads'

const DECODE_EXT = import.meta.url.endsWith('.ts') ? '.ts' : '.js'
const DECODE_URL = new URL(`./nsfw-picture-decode${DECODE_EXT}`, import.meta.url)

interface Task {
  path: string
  mediaType: string
  side: number
  limits: { megapixels: number; memoryMb: number }
}

interface Decoder {
  decodePicture(task: Task): Uint8Array
}

async function run(port: NonNullable<typeof parentPort>): Promise<void> {
  const task = workerData as Task
  try {
    const decoder = (await import(DECODE_URL.href)) as Decoder
    const data = decoder.decodePicture(task)
    port.postMessage({ frame: { width: task.side, height: task.side, data } }, [data.buffer as ArrayBuffer])
  } catch (error) {
    // A file that cannot be decoded is the expected failure: the caller judges it as an undecodable frame.
    port.postMessage({ failed: true, reason: error instanceof Error ? error.message : String(error) })
  }
}

if (!parentPort) throw new Error('nsfw-frame-worker.ts must be run as a worker_threads Worker, not imported.')
await run(parentPort)
