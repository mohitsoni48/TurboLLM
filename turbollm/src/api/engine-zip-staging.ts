// The engine zip upload's staging file (downloads-safety DLSF-C-042, DLSF-C-107): the multipart `file` part is written
// to `<dataDir>/engines/.uploads/<uuid>.zip` as it arrives, with value:dlsf.zip.max_upload_bytes enforced while it
// streams, so the archive is never held in memory. The route removes the file when the request ends. The upload slot
// is exclusive (engineWork.zipUploadInFlight), so a file already in the folder when an upload starts is a crash's
// leftover and is removed first.
import { randomUUID } from 'node:crypto'
import { createWriteStream, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Transform, type TransformCallback } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { MultipartError, multipartBoundary, readMultipart } from '../http/multipart'

/** The other parts of the form may take this much beside the file (the multipart framing and its fields). */
const FORM_SLACK_BYTES = 1024 * 1024

/** The upload is over the cap: its file part, or the whole request. */
export class UploadTooLarge extends Error {}

/** The request is not a multipart form with one `file` part. */
export class UploadFormError extends Error {}

export interface StagedUpload {
  /** The name the browser gave the file. */
  fileName: string
  path: string
}

/** Writes the form's `file` part to a new staging file under `uploadsDir`; throws UploadTooLarge past `maxBytes`,
 *  UploadFormError for a malformed form, and leaves no file behind when it throws. */
export async function stageZipUpload(request: Request, uploadsDir: string, maxBytes: number): Promise<StagedUpload> {
  const boundary = multipartBoundary(request.headers.get('content-type') ?? undefined)
  if (boundary === null || !request.body) throw new UploadFormError('A multipart form with one "file" field is required.')
  rmSync(uploadsDir, { recursive: true, force: true })
  mkdirSync(uploadsDir, { recursive: true })
  const path = join(uploadsDir, `${randomUUID()}.zip`)
  const names: string[] = []
  try {
    await readMultipart(capped(request.body, maxBytes + FORM_SLACK_BYTES), boundary, async (head, part) => {
      if (head.name !== 'file' || head.filename === null || names.length > 0) return void part.resume()
      names.push(head.filename)
      await pipeline(part, new ByteCap(maxBytes), createWriteStream(path, { flags: 'wx' }))
    })
  } catch (error) {
    rmSync(path, { force: true })
    if (error instanceof MultipartError) throw new UploadFormError('Could not read the uploaded form data.')
    throw error
  }
  if (names.length === 0) throw new UploadFormError('A multipart form with one "file" field is required.')
  return { fileName: names[0], path }
}

/** `body`, failing with UploadTooLarge once more than `max` bytes have arrived. */
function capped(body: ReadableStream<Uint8Array>, max: number): ReadableStream<Uint8Array> {
  const seen = { bytes: 0 }
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen.bytes += chunk.byteLength
        if (seen.bytes > max) controller.error(new UploadTooLarge())
        else controller.enqueue(chunk)
      },
    }),
  )
}

/** Passes bytes on until more than `max` have passed, then fails with UploadTooLarge. */
class ByteCap extends Transform {
  private passed = 0

  constructor(private readonly max: number) {
    super()
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void {
    this.passed += chunk.length
    if (this.passed > this.max) done(new UploadTooLarge())
    else done(null, chunk)
  }
}
