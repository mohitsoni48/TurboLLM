// The private media storage (MGEN-C-050, MGEN-C-052, MGEN-C-108): `<data>/media/<mediaId>`, written to
// `<data>/media/.tmp/<uuid>` with a byte cap and moved into place only when complete. A name a backend or an upload
// gave the file is never used. The swap record also lives in `<data>/media` and is never a media file.
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { open, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Transform, type TransformCallback } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { SNIFF_BYTES } from '../domain/content-type'
import type { ByteReader } from './image-dimensions'

/** A write stopped because the content went past the cap; nothing is kept. */
export class MediaTooLargeError extends Error {
  constructor(readonly cap: number) {
    super(`media content is larger than ${cap} bytes`)
  }
}

/** A finished temporary file, not yet in place. */
export interface StagedFile {
  path: string
  bytes: number
  /** The leading bytes, for sniffing the type. */
  head: Uint8Array
  /** SHA-256 of the whole content, hex (a with-media export describes each file by it, MGGL-C-105). */
  sha256: string
}

const TEMP_DIR = '.tmp'
const MEDIA_ID = /^[0-9a-f-]{36}$/

export class MediaFiles {
  readonly dir: string
  private readonly tempDir: string

  constructor(dataDir: string) {
    this.dir = join(dataDir, 'media')
    this.tempDir = join(this.dir, TEMP_DIR)
  }

  /** Removes every partial or temporary file a previous run left (boot recovery, MGEN-C-060.4). */
  clearTemp(): void {
    rmSync(this.tempDir, { recursive: true, force: true })
    mkdirSync(this.tempDir, { recursive: true })
  }

  /** Streams `source` into a temporary file, stopping with MediaTooLargeError past `cap` bytes. On any failure or
   *  abort the temporary file is removed before this rejects. */
  async stage(source: ReadableStream<Uint8Array> | Readable, cap: number, signal?: AbortSignal): Promise<StagedFile> {
    mkdirSync(this.tempDir, { recursive: true })
    const path = join(this.tempDir, randomUUID())
    const counter = new CappedCounter(cap)
    const input = source instanceof Readable ? source : Readable.fromWeb(source as import('node:stream/web').ReadableStream<Uint8Array>)
    try {
      await pipeline(input, counter, createWriteStream(path), signal ? { signal } : {})
      return { path, bytes: counter.bytes, head: counter.head(), sha256: counter.digest() }
    } catch (error) {
      await rm(path, { force: true })
      throw error
    }
  }

  /** Moves a staged file into place as `mediaId`. */
  async commit(staged: StagedFile, mediaId: string): Promise<void> {
    await rename(staged.path, this.pathOf(mediaId))
  }

  async discard(staged: StagedFile): Promise<void> {
    await rm(staged.path, { force: true })
  }

  /** A positional reader over a staged or stored file, for its image dimensions. */
  async withReader<T>(path: string, use: (read: ByteReader) => Promise<T>): Promise<T> {
    const handle = await open(path, 'r')
    try {
      return await use(async (offset, length) => {
        const buffer = Buffer.alloc(length)
        const { bytesRead } = await handle.read(buffer, 0, length, offset)
        return buffer.subarray(0, bytesRead)
      })
    } finally {
      await handle.close()
    }
  }

  pathOf(mediaId: string): string {
    if (!MEDIA_ID.test(mediaId)) throw new Error(`not a media ID: ${mediaId}`)
    return join(this.dir, mediaId)
  }

  exists(mediaId: string): boolean {
    try {
      return statSync(this.pathOf(mediaId)).isFile()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
  }

  /** The file as a stream, for a media read; `range` reads bytes `start` to `end` inclusive. */
  read(mediaId: string, range?: { start: number; end: number }): Readable {
    return createReadStream(this.pathOf(mediaId), range)
  }

  async remove(mediaId: string): Promise<void> {
    await rm(this.pathOf(mediaId), { force: true })
  }

  /** IDs of every file in place (for the orphan sweep). */
  storedIds(): string[] {
    try {
      return readdirSync(this.dir).filter((name) => MEDIA_ID.test(name))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }
}

/** Counts and hashes bytes through a pipeline, keeps the leading bytes, and fails once the count passes the cap. */
class CappedCounter extends Transform {
  bytes = 0
  private readonly hash = createHash('sha256')
  private readonly leading: Buffer[] = []
  private leadingBytes = 0

  constructor(private readonly cap: number) {
    super()
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void {
    this.bytes += chunk.length
    if (this.bytes > this.cap) {
      done(new MediaTooLargeError(this.cap))
      return
    }
    if (this.leadingBytes < SNIFF_BYTES) {
      this.leading.push(chunk.subarray(0, SNIFF_BYTES - this.leadingBytes))
      this.leadingBytes += Math.min(chunk.length, SNIFF_BYTES)
    }
    this.hash.update(chunk)
    done(null, chunk)
  }

  digest(): string {
    return this.hash.digest('hex')
  }

  head(): Uint8Array {
    return Buffer.concat(this.leading).subarray(0, SNIFF_BYTES)
  }
}
