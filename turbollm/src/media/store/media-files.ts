// The private media storage's files (MGEN-C-050, MGEN-C-052, MGEN-C-108): written to the temporary folder with a
// byte cap, moved into place only when complete, read, and removed. Where they live is the layout's (media-layout.ts).
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, mkdirSync, rmSync, statSync } from 'node:fs'
import { open, rename, rm } from 'node:fs/promises'
import { Readable, Transform, type TransformCallback } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { SNIFF_BYTES } from '../domain/content-type'
import type { ByteReader } from './image-dimensions'
import { MediaLayout } from './media-layout'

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

export class MediaFiles {
  readonly layout: MediaLayout

  constructor(dataDir: string) {
    this.layout = new MediaLayout(dataDir)
  }

  /** Removes every partial or temporary file a previous run left (boot recovery, MGEN-C-060.4). */
  clearTemp(): void {
    rmSync(this.layout.tempDir, { recursive: true, force: true })
    mkdirSync(this.layout.tempDir, { recursive: true })
  }

  /** Streams `source` into a temporary file, stopping with MediaTooLargeError past `cap` bytes. On any failure or
   *  abort the temporary file is removed before this rejects. */
  async stage(source: ReadableStream<Uint8Array> | Readable, cap: number, signal?: AbortSignal): Promise<StagedFile> {
    mkdirSync(this.layout.tempDir, { recursive: true })
    const path = this.layout.newTempPath()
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
    await rename(staged.path, this.layout.pathOf(mediaId))
  }

  async discard(staged: StagedFile): Promise<void> {
    await rm(staged.path, { force: true })
  }

  /** Removes a staged file before this returns (a store rolling back). */
  discardNow(staged: StagedFile): void {
    rmSync(staged.path, { force: true })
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

  exists(mediaId: string): boolean {
    try {
      return statSync(this.layout.pathOf(mediaId)).isFile()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
  }

  /** The file as a stream, for a media read; `range` reads bytes `start` to `end` inclusive. */
  read(mediaId: string, range?: { start: number; end: number }): Readable {
    return createReadStream(this.layout.pathOf(mediaId), range)
  }

  async remove(mediaId: string): Promise<void> {
    await rm(this.layout.pathOf(mediaId), { force: true })
  }

  /** Removes `mediaId`'s file before this returns (a delete asked to remove it now, a store rolling back). */
  removeNow(mediaId: string): void {
    rmSync(this.layout.pathOf(mediaId), { force: true })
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
