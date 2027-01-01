// The approved vector file dlsf_forwarded_range (specs/downloads-safety/validation/vectors/) and the judge of one
// transfer answer against a case's expectation: status, `content-range`, `accept-ranges`, ETag and exactly the bytes
// the case names of the stored file. A case names the item `m-1` and a 5 000 000-byte file; a test binds them to a
// real item (its media ID and bytes), so the ETag the case expects is `"<that item's ID>"`.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { sha256 } from './forward-storage'
import type { StoredItem } from './forwarded-transfer-world'
import type { TransferAsk, TransferOutcome } from './transfer-reading'

const VECTORS = fileURLToPath(new URL('../../../../../specs/downloads-safety/validation/vectors/dlsf_forwarded_range.json', import.meta.url))
const VECTOR_MEDIA_ID = 'm-1'

export interface RangeExpect {
  status: number
  bytes: [number, number] | null
  content_range: string | null
  accept_ranges: string
  etag: string
}

export interface RangeCase {
  id: string
  note: string
  input: { size: number; media_id: string; range: string | null; if_range: string | null; host_honours_range: boolean }
  expect: RangeExpect
}

export function forwardedRangeCases(): RangeCase[] {
  return (JSON.parse(readFileSync(VECTORS, 'utf8')) as { cases: RangeCase[] }).cases
}

export function forwardedRangeCase(id: string): RangeCase {
  const found = forwardedRangeCases().find((c) => c.id === id)
  if (!found) throw new Error(`dlsf_forwarded_range has no case ${id}`)
  return found
}

/** The request a case makes for `item`: its `Range`, and its `If-Range` with `m-1` read as the item's ID. */
export function askOf(c: RangeCase, item: StoredItem): TransferAsk {
  assert.equal(c.input.size, item.bytes.length, `${c.id} is written for a ${c.input.size}-byte file`)
  return {
    ...(c.input.range === null ? {} : { range: c.input.range }),
    ...(c.input.if_range === null ? {} : { ifRange: c.input.if_range.replace(VECTOR_MEDIA_ID, item.id) }),
  }
}

/** The observable answer, with its body as length and SHA-256 so a mismatch reads in a line. */
export function answerSeen(answer: TransferOutcome) {
  return {
    status: answer.status,
    contentRange: answer.headers?.get('content-range') ?? null,
    acceptRanges: answer.headers?.get('accept-ranges') ?? null,
    etag: answer.headers?.get('etag') ?? null,
    bodyLength: answer.bytes.length,
    bodySha256: sha256(answer.bytes),
  }
}

/** The answer a case expects for `item`. */
export function answerExpected(c: RangeCase, item: StoredItem): ReturnType<typeof answerSeen> {
  const body = c.expect.bytes === null ? Buffer.alloc(0) : item.bytes.subarray(c.expect.bytes[0], c.expect.bytes[1] + 1)
  return {
    status: c.expect.status,
    contentRange: c.expect.content_range,
    acceptRanges: c.expect.accept_ranges,
    etag: c.expect.etag.replace(VECTOR_MEDIA_ID, item.id),
    bodyLength: body.length,
    bodySha256: sha256(body),
  }
}

export function assertCaseAnswer(c: RangeCase, item: StoredItem, answer: TransferOutcome, where: string): void {
  assert.deepEqual(answerSeen(answer), answerExpected(c, item), `${c.id} ${where}: ${c.note}`)
  assert.equal(answer.failure, null, `${c.id} ${where}: the answer did not end cleanly: ${answer.failure}`)
}
