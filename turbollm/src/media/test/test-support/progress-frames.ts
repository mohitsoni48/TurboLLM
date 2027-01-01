// Preview frames and backend outputs the G2b tests control byte by byte.
//
// - Numbered preview frames: a PNG followed by its frame number and zero padding, so a subscriber's log shows which
//   frame it got, and big enough (default 2 MiB) that socket buffers hold only a few of them for a stalled reader.
// - `mgen.preview.data` is read as base64 or as a base64 data URL: the plan names the field (`{ job, seq, mime,
//   data }`) but not its encoding, so this is the tests' assumption.
// - HeldOutput: a backend output whose bytes the test releases, so "saving" lasts as long as the test needs.
import { Signal } from './deadline'
import { fixtureBytes } from './vectors'

const FRAME_MARK = 'mgen-frame:'
export const PREVIEW_FRAME_BYTES = 2 * 1024 * 1024

/** A preview frame carrying `frame` in its bytes, padded to `size` bytes. */
export function numberedFrame(frame: number, size = PREVIEW_FRAME_BYTES): Buffer {
  const head = Buffer.concat([fixtureBytes('input-4x4.png'), Buffer.from(`${FRAME_MARK}${frame};`)])
  return Buffer.concat([head, Buffer.alloc(Math.max(0, size - head.length))])
}

/** The frame number a numbered frame carries, or null for any other image. */
export function frameNumberOf(bytes: Buffer): number | null {
  const at = bytes.indexOf(FRAME_MARK)
  if (at < 0) return null
  const end = bytes.indexOf(';', at)
  return Number(bytes.subarray(at + FRAME_MARK.length, end).toString('latin1'))
}

/** The image bytes of an `mgen.preview` payload's `data`. */
export function previewBytes(data: unknown): Buffer {
  if (typeof data !== 'string') throw new Error(`mgen.preview data is ${typeof data}, not a base64 string`)
  const comma = data.startsWith('data:') ? data.indexOf(',') : -1
  return Buffer.from(comma >= 0 ? data.slice(comma + 1) : data, 'base64')
}

/** The frame numbers of the `mgen.preview` events of `jobId` among `events`, in receive order. */
export function framesOf(events: { event: string; data: Record<string, unknown> }[], jobId: string): number[] {
  return events
    .filter((e) => e.event === 'mgen.preview' && e.data.job === jobId)
    .map((e) => frameNumberOf(previewBytes(e.data.data)) ?? Number.NaN)
}

/** Reads a preview reference from a status read: a URL or a path on the daemon's origin. */
export async function readPreviewReference(origin: string, reference: string): Promise<{ status: number; type: string; bytes: Buffer }> {
  const res = await fetch(new URL(reference, origin), { signal: AbortSignal.timeout(30_000) })
  return { status: res.status, type: res.headers.get('content-type') ?? '', bytes: Buffer.from(await res.arrayBuffer()) }
}

/** The PNG signature: a preview reference "reads as an image". */
export function isPng(bytes: Buffer): boolean {
  return bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
}

/** A backend output (test-backend's BackendOutput) that sends `head` at once and the rest only on `finish`. */
export class HeldOutput {
  private readonly restAskedFor: Signal
  private sendRest: ((rest: Uint8Array) => void) | null = null
  private readonly restPromise: Promise<Uint8Array>

  constructor(
    readonly name: string,
    readonly declaredType: string,
    private readonly head: Uint8Array,
  ) {
    this.restAskedFor = new Signal(`held output ${name}`, 'the daemon did not read past the head')
    this.restPromise = new Promise<Uint8Array>((resolve) => {
      this.sendRest = resolve
    })
  }

  /** Resolves once the reader asks for the bytes after the head; rejects at `deadlineMs` when it never does. */
  pulled(deadlineMs?: number): Promise<void> {
    return this.restAskedFor.wait(deadlineMs)
  }

  /** Called by the daemon's store to read the output. */
  async open(): Promise<ReadableStream<Uint8Array>> {
    const head = this.head
    const rest = this.restPromise
    const markPulled = () => this.restAskedFor.fire()
    const state = { headSent: false, done: false }
    return new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          if (!state.headSent) {
            state.headSent = true
            controller.enqueue(head)
            return
          }
          if (state.done) return
          markPulled()
          const bytes = await rest
          state.done = true
          if (bytes.length > 0) controller.enqueue(bytes)
          controller.close()
        },
      },
      { highWaterMark: 0 },
    )
  }

  /** Sends the rest of the file and ends it. */
  finish(rest: Uint8Array): void {
    this.sendRest?.(rest)
  }
}
