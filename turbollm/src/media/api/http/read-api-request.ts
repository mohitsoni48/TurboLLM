// A media API request body as it arrives (MGAP-C-102): JSON, or multipart/form-data whose text parts are fields and
// whose file parts are input files, each kept up to just past the input limit so an oversized one is refused by size
// without holding all of it. A body that is no JSON object answers the gateway's existing refusal.
import { MGEN_LIMITS } from '../../domain/values'
import { MultipartError, multipartBoundary, readMultipart } from '../../../http/multipart'
import { collect } from '../../http/submission-body'
import type { ApiRequestFile, ApiRequestInput } from '../domain/api-request'

/** The most one text part of a form may hold. */
const TEXT_PART_MAX_BYTES = 1024 * 1024

export type ReadBody = Pick<ApiRequestInput, 'bodyType' | 'body' | 'files'> | { notAnObject: true }

/** The body of a POST request; GET and DELETE carry none. */
export async function readApiBody(request: Request): Promise<ReadBody> {
  if (request.method !== 'POST') return { bodyType: 'none', body: {}, files: [] }
  const contentType = request.headers.get('content-type') ?? ''
  const boundary = multipartBoundary(contentType)
  if (boundary !== null) return readForm(request, boundary)
  if (contentType !== '' && !/\bjson\b/i.test(contentType)) {
    await request.body?.cancel()
    return { bodyType: 'none', body: {}, files: [] }
  }
  return readJson(await request.text())
}

function readJson(text: string): ReadBody {
  try {
    const body = JSON.parse(text) as unknown
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return { notAnObject: true }
    return { bodyType: 'json', body, files: [] }
  } catch (error) {
    if (error instanceof SyntaxError) return { notAnObject: true }
    throw error
  }
}

async function readForm(request: Request, boundary: string): Promise<ReadBody> {
  const body: Record<string, unknown> = {}
  const files: ApiRequestFile[] = []
  if (!request.body) return { bodyType: 'multipart', body, files }
  try {
    await readMultipart(request.body, boundary, async (head, part) => {
      if (head.filename !== null) {
        const file = await collect(part, MGEN_LIMITS.inputMaxBytes + 1)
        files.push({ field: head.name, bytes: file.bytes, size: file.size })
      } else {
        body[head.name] = (await collect(part, TEXT_PART_MAX_BYTES)).bytes.toString('utf8')
      }
    })
  } catch (error) {
    if (error instanceof MultipartError) return { notAnObject: true }
    throw error
  }
  return { bodyType: 'multipart', body, files }
}
