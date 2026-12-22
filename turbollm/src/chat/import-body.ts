// The body of a chat import (MGGL-C-106, SB-13), told apart by content, never by name or declared type: a zip archive
// (a with-media export) is streamed to a temporary file under the gallery's import folder, at most
// `value:mggl.import.max_bytes`; anything else is read as a JSON chat file of at most 64 MiB (SF-17). Past either cap
// the read stops at once and nothing is kept.
import { randomUUID } from 'node:crypto'
import { createWriteStream, mkdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Transform, type TransformCallback } from 'node:stream'
import { pipeline } from 'node:stream/promises'

export type ImportBody =
  | { kind: 'json'; text: string }
  | { kind: 'archive'; path: string; bytes: number }
  | { kind: 'too_large' }
  /** An archive where no import folder is set up (a daemon without media generation). */
  | { kind: 'archive_unsupported' }

export interface ImportCaps {
  archiveBytes: number
  jsonBytes: number
}

const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04]

class CapPassed extends Error {}

export async function readImportBody(request: Request, tempDir: string | null, caps: ImportCaps): Promise<ImportBody> {
  if (!request.body) return { kind: 'json', text: '' }
  const reader = request.body.getReader()
  const head: Uint8Array[] = []
  let headBytes = 0
  while (headBytes < ZIP_SIGNATURE.length) {
    const next = await reader.read()
    if (next.done) break
    head.push(next.value)
    headBytes += next.value.length
  }
  const first = Buffer.concat(head)
  const archive = ZIP_SIGNATURE.every((byte, i) => first[i] === byte)
  if (archive && !tempDir) {
    await reader.cancel()
    return { kind: 'archive_unsupported' }
  }
  const chunks = rest(first, reader)
  return archive && tempDir ? spill(chunks, tempDir, caps.archiveBytes, reader) : collect(chunks, caps.jsonBytes, reader)
}

async function* rest(first: Buffer, reader: ReadableStreamDefaultReader<Uint8Array>): AsyncGenerator<Uint8Array> {
  if (first.length > 0) yield first
  for (let next = await reader.read(); !next.done; next = await reader.read()) yield next.value
}

async function collect(chunks: AsyncGenerator<Uint8Array>, cap: number, reader: ReadableStreamDefaultReader<Uint8Array>): Promise<ImportBody> {
  const kept: Uint8Array[] = []
  let size = 0
  for await (const chunk of chunks) {
    size += chunk.length
    if (size > cap) {
      await reader.cancel()
      return { kind: 'too_large' }
    }
    kept.push(chunk)
  }
  return { kind: 'json', text: Buffer.concat(kept).toString('utf8') }
}

async function spill(chunks: AsyncGenerator<Uint8Array>, dir: string, cap: number, reader: ReadableStreamDefaultReader<Uint8Array>): Promise<ImportBody> {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${randomUUID()}.part`)
  const counter = new Capped(cap)
  try {
    await pipeline(Readable.from(chunks), counter, createWriteStream(path))
    return { kind: 'archive', path, bytes: counter.bytes }
  } catch (error) {
    await rm(path, { force: true })
    if (!(error instanceof CapPassed)) throw error
    await reader.cancel()
    return { kind: 'too_large' }
  }
}

class Capped extends Transform {
  bytes = 0

  constructor(private readonly cap: number) {
    super()
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void {
    this.bytes += chunk.length
    done(this.bytes > this.cap ? new CapPassed() : null, this.bytes > this.cap ? undefined : chunk)
  }
}
