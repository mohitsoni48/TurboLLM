// The Image answer (MGAP-C-010, MGAP-C-013, MGAP-C-103): `created`, one `data` entry per media item of the job in its
// order, and the `turbollm` block. Base64 is written as the stored file is read, in chunks of a multiple of 3 bytes,
// never holding a whole item; a `url` entry is the parent media read on the origin the request arrived on.
import type { Readable } from 'node:stream'
import type { JobRecord } from '../queue/job-record'

export interface StoredItem {
  id: string
  bytes: number
  open(): Readable | null
}

export interface ImageAnswerInput {
  record: JobRecord
  items: StoredItem[]
  format: 'b64_json' | 'url'
  /** The scheme, host and port the request arrived on. */
  origin: string
  /** The request fields the API did not use, joined with the job's own. */
  ignored: string[]
}

/** The answer's fields other than `data`. */
export function imageAnswerHead(input: ImageAnswerInput): { created: number; turbollm: Record<string, unknown> } {
  const { record } = input
  const resolved = record.resolved
  return {
    created: Math.floor((record.timestamps.queued ?? 0) / 1000),
    turbollm: {
      job_id: record.id,
      media_ids: record.media_ids,
      mode: record.mode,
      size: `${resolved.width}x${resolved.height}`,
      seed: resolved.seed,
      steps: resolved.steps,
      workflow: { name: record.workflow?.name, version: record.workflow?.version },
      ignored_fields: [...new Set([...input.ignored, ...record.ignored_fields])],
    },
  }
}

/** The answer as it is logged and as a `url` answer is sent; `b64_json` entries hold no bytes here. */
export function imageAnswerSummary(input: ImageAnswerInput): Record<string, unknown> {
  const head = imageAnswerHead(input)
  const data = input.items.map((item) => (input.format === 'url' ? { url: urlOf(input.origin, item.id) } : { b64_json: '' }))
  return { created: head.created, data, turbollm: head.turbollm }
}

function urlOf(origin: string, mediaId: string): string {
  return `${origin}/api/v1/media/${encodeURIComponent(mediaId)}/file`
}

/** The answer body as a stream of JSON text. */
export function imageAnswerBody(input: ImageAnswerInput): ReadableStream<Uint8Array> {
  if (input.format === 'url') return textStream(JSON.stringify(imageAnswerSummary(input)))
  const head = imageAnswerHead(input)
  const encoder = new TextEncoder()
  async function* parts(): AsyncGenerator<string> {
    yield `{"created":${head.created},"data":[`
    for (const [index, item] of input.items.entries()) {
      yield `${index > 0 ? ',' : ''}{"b64_json":"`
      yield* base64Of(item)
      yield '"}'
    }
    yield `],"turbollm":${JSON.stringify(head.turbollm)}}`
  }
  const source = parts()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await source.next()
      if (next.done) controller.close()
      else controller.enqueue(encoder.encode(next.value))
    },
    async cancel() {
      await source.return(undefined)
    },
  })
}

/** The item's base64, encoded as its file is read. */
async function* base64Of(item: StoredItem): AsyncGenerator<string> {
  const file = item.open()
  if (!file) return
  let carry: Buffer = Buffer.alloc(0)
  try {
    for await (const chunk of file) {
      const bytes = carry.length > 0 ? Buffer.concat([carry, chunk as Buffer]) : (chunk as Buffer)
      const whole = bytes.length - (bytes.length % 3)
      if (whole > 0) yield bytes.subarray(0, whole).toString('base64')
      carry = bytes.subarray(whole)
    }
    if (carry.length > 0) yield carry.toString('base64')
  } finally {
    file.destroy()
  }
}

function textStream(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text)
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  })
}
