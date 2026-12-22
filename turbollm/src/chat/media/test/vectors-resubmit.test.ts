// mgch_resubmit over the planned domain/resubmit.ts: what a card's Retry and a reply's Regenerate submit. Both keep
// the requested fields and input (an empty seed stays empty) under a new request key; Retry keeps the part's origin
// and replaces the part's job, Regenerate uses the new reply version; neither resumes the model, except Regenerate
// of a model reply, which asks the model again and submits nothing itself.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../../media/test/test-support/seam'
import { chatCaseCriteria, chatVectorTestName, loadChatVectors } from './test-support/chat-vectors'
import { withSnakeCaseKeys } from './test-support/domain-vector-keys'

interface ResubmittedPart {
  forced: boolean
  requested: Record<string, unknown>
  /** The reply version the part belongs to. */
  origin: string
  requestKey: string
}

interface Resubmission {
  submits: Record<string, unknown> | null
  origin: string
  callsModel: boolean
  newRequestKey: boolean
  replacesPartJob: boolean
}

type ResubmissionFor = (action: 'retry' | 'regenerate', part: ResubmittedPart, newVersion: string | null) => Resubmission

interface ResubmitInput {
  action: 'retry' | 'regenerate'
  part: { forced: boolean; requested: Record<string, unknown>; origin: string; request_key: string }
  new_version: string | null
}

const vectors = loadChatVectors<ResubmitInput, Record<string, unknown>>('mgch_resubmit')

for (const entry of vectors.cases) {
  test(chatVectorTestName(vectors, entry), async () => {
    const resubmission = await seamFunction<ResubmissionFor>('chat/media/domain/resubmit.ts', 'resubmission', chatCaseCriteria(vectors, entry))
    const { forced, requested, origin, request_key } = entry.input.part
    const submitted = resubmission(entry.input.action, { forced, requested: { ...requested }, origin, requestKey: request_key }, entry.input.new_version)

    assert.deepEqual(withSnakeCaseKeys({ ...submitted }), entry.expect)
  })
}
