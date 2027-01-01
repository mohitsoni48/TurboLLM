// A workflow file as an import or a replacement carries it (MGWF-C-040): the `file` part of a multipart body, kept up
// to just past the import limit so an oversized file is refused by size without holding all of it.
import { MGWF_VALUES } from '../workflows/domain/values'
import { MultipartError, multipartBoundary, readMultipart } from '../../http/multipart'
import { collect } from './submission-body'

export type WorkflowFileBody = { ok: true; bytes: Uint8Array; fileName: string } | { ok: false }

export async function readWorkflowFile(request: Request): Promise<WorkflowFileBody> {
  const boundary = multipartBoundary(request.headers.get('content-type') ?? undefined)
  if (boundary === null || !request.body) return { ok: false }
  const files: { bytes: Uint8Array; fileName: string }[] = []
  try {
    await readMultipart(request.body, boundary, async (head, part) => {
      if (head.name !== 'file' || files.length > 0) return void part.resume()
      const kept = await collect(part, MGWF_VALUES.importMaxBytes + 1)
      files.push({ bytes: kept.bytes, fileName: head.filename ?? 'workflow.json' })
    })
  } catch (error) {
    if (error instanceof MultipartError) return { ok: false }
    throw error
  }
  return files[0] ? { ok: true, ...files[0] } : { ok: false }
}
