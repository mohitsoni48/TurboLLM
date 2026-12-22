// vector:mgap_request through the planned pure seam `media/api/domain/api-request.ts` mediaApiSubmission (plan
// section 2), and its Idempotency-Key cases also through `domain/idempotency-key.ts` checkIdempotencyKey. Installed
// workflows are the vector file's: flux-dev (text to image), flux-dev-edit (image to image), wan-t2v, wan-i2v.
// rq-053 (a JSON array) is the gateway's existing refusal made while reading the body, before this function runs, so
// it is checked on the daemon (images-refusals.test.ts), not here.
import assert from 'node:assert/strict'
import test from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { fixtureBytes } from '../../test/test-support/vectors'
import { loadApiVectors, MGAP_VALUES, vectorTestName, vectorText } from './test-support/jobs-api'

interface RequestInput {
  endpoint: string
  body_type: 'json' | 'multipart' | 'none'
  body: unknown
  files?: { field: string; head_hex: string; bytes: number }[]
  query?: Record<string, string>
  idempotency_key?: unknown
}

interface RequestExpect {
  submission?: Record<string, unknown>
  ignored_fields?: string[]
  response_format?: string
  accepted?: boolean
  error?: { status: number; type: string; code: string; message_key: string | null; param?: string; fields?: string[] }
}

type Accepted = { ok: true; submission: Record<string, unknown>; ignored: string[]; responseFormat?: string; requestKey: string | null; imageField?: string }
type Refused = { ok: false; cause: string; param?: string; fields?: string[] }
type MediaApiSubmission = (request: Record<string, unknown>, installed: { workflowIds(mode: string): readonly string[] }) => Accepted | Refused
type CheckIdempotencyKey = (header: string | undefined) => { ok: true; key: string | null } | { ok: false }

const SEAM = 'media/api/domain/api-request.ts'
const KEY_SEAM = 'media/api/domain/idempotency-key.ts'
const INSTALLED: Record<string, string[]> = {
  text_to_image: ['flux-dev'],
  image_to_image: ['flux-dev-edit'],
  text_to_video: ['wan-t2v'],
  image_to_video: ['wan-i2v'],
}
const installed = { workflowIds: (mode: string) => INSTALLED[mode] ?? [] }

/** The parent submission fields the mapping may set; one the case does not name must be absent. */
const SUBMISSION_FIELDS = ['mode', 'prompt', 'negative_prompt', 'width', 'height', 'length_s', 'seed', 'steps', 'workflow_id'] as const

/** The cause the planned errors mapping (`apiErrorAnswer`, mgap_error_map) turns into the case's code and message. */
const CAUSE_OF_MESSAGE: Record<string, string> = {
  'mgen.error.field_invalid': 'invalid_input',
  'mgap.error.invalid_size': 'invalid_size',
  'mgap.error.invalid_response_format': 'invalid_response_format',
  'mgap.error.n_unsupported': 'n_unsupported',
  'mgap.error.unsupported_parameter': 'unsupported_parameter',
  'mgap.error.invalid_content_type': 'invalid_content_type',
  'mgap.error.idempotency_key': 'invalid_idempotency_key',
}

const vectors = loadApiVectors<RequestInput, RequestExpect>('mgap_request')

/** A file part of `bytes` bytes beginning with `head_hex`; a PNG head is the real 4x4 PNG fixture, padded. */
function filePart(file: { field: string; head_hex: string; bytes: number }): { field: string; bytes: Uint8Array } {
  const head = Buffer.from(file.head_hex, 'hex')
  const png = fixtureBytes('input-4x4.png')
  const start = png.subarray(0, head.length).equals(head) ? png : head
  const bytes = Buffer.alloc(file.bytes)
  start.copy(bytes, 0, 0, Math.min(start.length, file.bytes))
  return { field: file.field, bytes }
}

function requestOf(input: RequestInput): Record<string, unknown> {
  const body = input.body && typeof input.body === 'object' && !Array.isArray(input.body)
    ? Object.fromEntries(Object.entries(input.body).map(([field, value]) => [field, vectorText(value)]))
    : input.body
  const key = input.idempotency_key === undefined ? undefined : vectorText(input.idempotency_key)
  return {
    endpoint: input.endpoint,
    bodyType: input.body_type,
    body,
    files: (input.files ?? []).map(filePart),
    query: input.query ?? {},
    ...(key === undefined ? {} : { idempotencyKey: key }),
  }
}

for (const entry of vectors.cases.filter((c) => c.id !== 'rq-053')) {
  test(vectorTestName(vectors, entry, 'MGAP-C-102'), async () => {
    const mediaApiSubmission = await seamFunction<MediaApiSubmission>(SEAM, 'mediaApiSubmission', 'MGAP-C-102')
    const result = mediaApiSubmission(requestOf(entry.input), installed)
    const { expect } = entry
    if (expect.error) {
      assert.equal(result.ok, false, `${entry.id} is refused, not accepted: ${JSON.stringify(result)}`)
      const refused = result as Refused
      assert.equal(refused.cause, CAUSE_OF_MESSAGE[expect.error.message_key ?? ''], `${entry.id} cause`)
      if (expect.error.param !== undefined) assert.equal(refused.param, expect.error.param, `${entry.id} param`)
      if (expect.error.fields) assert.deepEqual(refused.fields, expect.error.fields, `${entry.id} every offending field by its request name`)
      return
    }
    assert.equal(result.ok, true, `${entry.id} is accepted: ${JSON.stringify(result)}`)
    const accepted = result as Accepted
    if (expect.accepted) return
    const wanted = expect.submission ?? {}
    for (const field of SUBMISSION_FIELDS) assert.deepEqual(accepted.submission[field], wanted[field], `${entry.id} submission ${field}`)
    assert.equal(accepted.imageField, wanted.input_image, `${entry.id} the file part that becomes the input image`)
    assert.equal(accepted.requestKey, wanted.request_key ?? null, `${entry.id} request key`)
    assert.deepEqual([...accepted.ignored].sort(), expect.ignored_fields ?? [], `${entry.id} ignored fields, as a set`)
    assert.equal(accepted.responseFormat, expect.response_format, `${entry.id} response_format`)
  })
}

const keyCases = vectors.cases.filter((c) => c.input.idempotency_key !== undefined)

test('MGAP-C-050.4 MGAP-C-109 checkIdempotencyKey accepts 1 to value:mgap.idempotency_key.max_chars printable characters, as mgap_request rq-049 to rq-052', async () => {
  const checkIdempotencyKey = await seamFunction<CheckIdempotencyKey>(KEY_SEAM, 'checkIdempotencyKey', 'MGAP-C-050.4')
  assert.equal(keyCases.length, 4, 'the vector file has the four key cases')
  for (const entry of keyCases) {
    const verdict = checkIdempotencyKey(vectorText(entry.input.idempotency_key) as string)
    assert.equal(verdict.ok, entry.expect.error === undefined, `${entry.id} ${entry.note}`)
  }
  assert.deepEqual(checkIdempotencyKey(undefined), { ok: true, key: null }, 'no header is no key')
  const longest = 'k'.repeat(MGAP_VALUES.idempotencyKeyMaxChars)
  assert.deepEqual(checkIdempotencyKey(longest), { ok: true, key: longest }, 'the boundary key is kept as sent')
  assert.equal(checkIdempotencyKey('tab\tinside').ok, false, 'a tab is not printable')
})
