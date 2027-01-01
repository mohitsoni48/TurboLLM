// A submission as it arrives (MGEN-C-010, MGEN-C-011): a JSON body, or multipart with the JSON in a `request` part and
// the input image in an `input_image` part. The image is kept up to just past the input limit, so an oversized one is
// refused by size without holding all of it.
import type { Readable } from 'node:stream'
import type { FieldFailure } from '../domain/submission'
import { MGEN_LIMITS } from '../domain/values'
import type { ReceivedImage } from '../queue/submission-intake'
import { MultipartError, multipartBoundary, readMultipart } from '../../http/multipart'

/** The most a `request` part may hold. */
const REQUEST_PART_MAX_BYTES = 1024 * 1024

export type SubmissionBody = { ok: true; body: Record<string, unknown>; image: ReceivedImage | null } | { ok: false; fields: FieldFailure[] }

export async function readSubmission(request: Request): Promise<SubmissionBody> {
  const boundary = multipartBoundary(request.headers.get('content-type') ?? undefined)
  if (boundary === null) return parsed(await request.text(), null)
  if (!request.body) return badBody()
  let text = ''
  let image: ReceivedImage | null = null
  try {
    await readMultipart(request.body, boundary, async (head, part) => {
      if (head.name === 'request') text = (await collect(part, REQUEST_PART_MAX_BYTES)).bytes.toString('utf8')
      else if (head.name === 'input_image') image = await collect(part, MGEN_LIMITS.inputMaxBytes + 1)
      else part.resume()
    })
  } catch (error) {
    if (error instanceof MultipartError) return badBody()
    throw error
  }
  return parsed(text, image)
}

function parsed(text: string, image: ReceivedImage | null): SubmissionBody {
  try {
    const body = JSON.parse(text) as unknown
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return badBody()
    return { ok: true, body: body as Record<string, unknown>, image }
  } catch (error) {
    if (error instanceof SyntaxError) return badBody()
    throw error
  }
}

function badBody(): SubmissionBody {
  return { ok: false, fields: [{ field: 'request', rule: 'must be a JSON object' }] }
}

/** Reads a part to its end, keeping at most `keep` bytes; `size` counts every byte. */
export async function collect(part: Readable, keep: number): Promise<ReceivedImage & { bytes: Buffer }> {
  const chunks: Buffer[] = []
  let kept = 0
  let size = 0
  for await (const chunk of part) {
    const bytes = chunk as Buffer
    size += bytes.length
    if (kept >= keep) continue
    const piece = bytes.subarray(0, keep - kept)
    chunks.push(piece)
    kept += piece.length
  }
  return { bytes: Buffer.concat(chunks), size }
}
