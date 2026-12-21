// The size-limit side of the store checks (MGEN-C-055.2, MGEN-C-055.3): files of `value:mgen.media.max_bytes` are
// never read into memory. Registrations stream them from disk in a multipart body (ContractClient.registerFromDisk
// reads the whole file), media reads hash the answer as it streams, and a test backend's output streams from disk.
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, statSync } from 'node:fs'
import { type IncomingMessage, request } from 'node:http'
import { basename, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import type { RegisterDetails } from './contract-client'
import type { BackendEvent, BackendInputs, BackendJob, BackendOutput, TestBackend } from './test-backend'

const UPLOAD_DEADLINE_MS = 600_000
const REPO = fileURLToPath(new URL('../../../../../', import.meta.url))

export interface SizeLimitFiles {
  atLimit: string
  overLimit: string
}

/** Writes `media-at-limit.mp4` and `media-over-limit.mp4` into `dir` with the committed generator (checks.md). */
export function writeSizeLimitFiles(dir: string): SizeLimitFiles {
  execFileSync('python3', ['-B', 'tools/reference/mgen_fixtures.py', '--large', dir], { cwd: REPO, stdio: 'ignore' })
  return { atLimit: join(dir, 'media-at-limit.mp4'), overLimit: join(dir, 'media-over-limit.mp4') }
}

export interface StreamedAnswer {
  status: number
  body: Record<string, unknown>
}

/** POST <origin><prefix>/media with `details` and the file at `path` streamed from disk. The answer is taken as soon
 *  as the daemon gives it, even before the upload ended (a refusal at the cap). */
export async function registerStreamed(
  origin: string,
  path: string,
  declaredType: string,
  details: RegisterDetails,
  headers: Record<string, string> = {},
): Promise<StreamedAnswer> {
  const boundary = `mgen-${randomUUID()}`
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="details"\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(details)}\r\n` +
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${basename(path)}"\r\nContent-Type: ${declaredType}\r\n\r\n`,
  )
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`)
  const req = request(`${origin}/api/v1/media`, {
    method: 'POST',
    headers: { ...headers, 'content-type': `multipart/form-data; boundary=${boundary}`, 'content-length': head.length + statSync(path).size + tail.length },
    signal: AbortSignal.timeout(UPLOAD_DEADLINE_MS),
  })
  let answered = false
  const answer = new Promise<StreamedAnswer>((resolve, reject) => {
    req.once('error', reject)
    req.once('response', (res) => {
      readJson(res).then((body) => {
        answered = true
        resolve({ status: res.statusCode ?? 0, body })
        req.destroy()
      }, reject)
    })
  })
  const upload = pipeline(Readable.from(multipartBody(head, path, tail)), req).catch((error: unknown) => {
    if (!answered) throw error
  })
  const [result] = await Promise.all([answer, upload])
  return result
}

async function* multipartBody(head: Buffer, path: string, tail: Buffer): AsyncGenerator<Buffer> {
  yield head
  for await (const chunk of createReadStream(path)) yield chunk as Buffer
  yield tail
}

async function readJson(res: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of res) chunks.push(chunk as Buffer)
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text) return {}
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch (error) {
    if (error instanceof SyntaxError) return { raw: text.slice(0, 200) }
    throw error
  }
}

export interface StreamedRead {
  status: number
  type: string
  bytes: number
  sha256: string
}

/** GET <origin><prefix>/media/:id/file, hashed as it streams. */
export async function readStreamed(origin: string, mediaId: string, headers: Record<string, string> = {}, prefix = '/api/v1'): Promise<StreamedRead> {
  const res = await fetch(`${origin}${prefix}/media/${encodeURIComponent(mediaId)}/file`, { headers, signal: AbortSignal.timeout(UPLOAD_DEADLINE_MS) })
  const hash = createHash('sha256')
  let bytes = 0
  if (res.body) {
    for await (const chunk of res.body) {
      hash.update(chunk)
      bytes += chunk.byteLength
    }
  }
  return { status: res.status, type: res.headers.get('content-type') ?? '', bytes, sha256: hash.digest('hex') }
}

/** SHA-256 of a file on disk, streamed. */
export async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/** The test backend with every job's output replaced by one file streamed from disk (the backend contract only). */
export class DiskOutputBackend {
  readonly kind = 'test'

  constructor(
    readonly inner: TestBackend,
    private readonly path: string,
    private readonly declaredType: string,
  ) {}

  availability(): ReturnType<TestBackend['availability']> {
    return this.inner.availability()
  }

  modes(): ReturnType<TestBackend['modes']> {
    return this.inner.modes()
  }

  sharesGpu(): boolean {
    return this.inner.sharesGpu()
  }

  accept(job: BackendJob, inputs: BackendInputs, workflow: unknown): Promise<void> {
    return this.inner.accept(job, inputs, workflow)
  }

  interrupt(jobId: string): Promise<void> {
    return this.inner.interrupt(jobId)
  }

  remove(jobId: string): Promise<void> {
    return this.inner.remove(jobId)
  }

  subscribe(listener: (event: BackendEvent) => void): () => void {
    return this.inner.subscribe((event) => listener(event.type === 'outputs' ? { ...event, outputs: [this.output()] } : event))
  }

  private output(): BackendOutput {
    return {
      name: basename(this.path),
      declaredType: this.declaredType,
      open: async () => Readable.toWeb(createReadStream(this.path)) as ReadableStream<Uint8Array>,
    }
  }
}
