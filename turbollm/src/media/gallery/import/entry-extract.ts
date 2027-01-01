// Unpacks one archive entry to a temporary file (MGGL-C-042, MGGL-C-109), counting the bytes it actually gives, never
// the size its directory declares: it stops past the per-item cap or past what the import may still unpack, and
// hashes and keeps the leading bytes on the way, so the entry is checked before anything is registered from it.
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { rm } from 'node:fs/promises'
import { Transform, type TransformCallback } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { SNIFF_BYTES } from '../../domain/content-type'
import { openEntry, type ZipEntry } from '../zip/zip-reader'

export type Extracted =
  | { kind: 'file'; path: string; bytes: number; sha256: string; head: Uint8Array }
  /** Past the per-item cap: the entry is left out. */
  | { kind: 'too_large' }
  /** Past what the whole import may unpack: the import is refused. */
  | { kind: 'unpacked_too_large' }
  /** Not stored or deflated, or its data is corrupt: left out as not media. */
  | { kind: 'unreadable' }

class Stop extends Error {
  constructor(readonly reason: 'too_large' | 'unpacked_too_large') {
    super(reason)
  }
}

export async function extractEntry(archive: string, entry: ZipEntry, target: string, caps: { item: number; left: number }): Promise<Extracted> {
  const source = await openEntry(archive, entry)
  if (!source) return { kind: 'unreadable' }
  const counter = new EntryCounter(caps)
  try {
    await pipeline(source, counter, createWriteStream(target))
    return { kind: 'file', path: target, bytes: counter.bytes, sha256: counter.digest(), head: counter.head() }
  } catch (error) {
    await rm(target, { force: true })
    if (error instanceof Stop) return { kind: error.reason }
    if (isDataError(error)) return { kind: 'unreadable' }
    throw error
  }
}

/** A zlib failure on corrupt deflated data. */
function isDataError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code
  return typeof code === 'string' && code.startsWith('Z_')
}

class EntryCounter extends Transform {
  bytes = 0
  private readonly hash = createHash('sha256')
  private readonly leading: Buffer[] = []
  private leadingBytes = 0

  constructor(private readonly caps: { item: number; left: number }) {
    super()
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void {
    this.bytes += chunk.length
    const stop = this.stop()
    if (stop) {
      done(stop)
      return
    }
    if (this.leadingBytes < SNIFF_BYTES) {
      this.leading.push(chunk.subarray(0, SNIFF_BYTES - this.leadingBytes))
      this.leadingBytes += Math.min(chunk.length, SNIFF_BYTES)
    }
    this.hash.update(chunk)
    done(null, chunk)
  }

  private stop(): Stop | null {
    if (this.bytes > this.caps.left) return new Stop('unpacked_too_large')
    return this.bytes > this.caps.item ? new Stop('too_large') : null
  }

  digest(): string {
    return this.hash.digest('hex')
  }

  head(): Uint8Array {
    return Buffer.concat(this.leading).subarray(0, SNIFF_BYTES)
  }
}
