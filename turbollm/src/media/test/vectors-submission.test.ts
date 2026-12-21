// mgen_submission over the planned domain/submission.ts: every offending field is named, together.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from './test-support/seam'
import { caseCriteria, type VectorText, vectorTestName, vectorText } from './test-support/vector-cases'
import { loadVectors } from './test-support/vectors'

interface InputImage {
  contentType: string
  bytes: number
  width: number
  height: number
}

interface Submission {
  mode: string
  prompt: string
  negativePrompt?: string
  inputImage: InputImage | null
  lengthS?: number
  steps?: number
  seed?: number | null
}

type SubmissionVerdict =
  | { accepted: true }
  | { accepted: false; category: 'invalid_input'; fields: { field: string; rule: string }[] }

type ValidateSubmission = (submission: Submission) => SubmissionVerdict

interface VectorSubmission {
  mode: string
  prompt?: VectorText
  negative_prompt?: VectorText
  input_image: { content_type: string; bytes: number; width: number; height: number } | null
  length_s?: number
  steps?: number
  seed?: number | null
}

type VectorVerdict = { accepted: true } | { accepted: false; category: string; fields: string[] }

const vectors = loadVectors<VectorSubmission, VectorVerdict>('mgen_submission')

function submissionOf(input: VectorSubmission): Submission {
  const image = input.input_image
  return {
    mode: input.mode,
    prompt: input.prompt === undefined ? '' : vectorText(input.prompt),
    ...(input.negative_prompt === undefined ? {} : { negativePrompt: vectorText(input.negative_prompt) }),
    inputImage: image && { contentType: image.content_type, bytes: image.bytes, width: image.width, height: image.height },
    ...(input.length_s === undefined ? {} : { lengthS: input.length_s }),
    ...(input.steps === undefined ? {} : { steps: input.steps }),
    ...(input.seed === undefined ? {} : { seed: input.seed }),
  }
}

/** The verdict in the vector's shape: offending field names, sorted, each named once. */
function vectorVerdictOf(verdict: SubmissionVerdict): VectorVerdict {
  if (verdict.accepted) return { accepted: true }
  const fields = [...new Set(verdict.fields.map((failure) => failure.field))].sort()
  return { accepted: false, category: verdict.category, fields }
}

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry), async () => {
    const validateSubmission = await seamFunction<ValidateSubmission>(
      'media/domain/submission.ts',
      'validateSubmission',
      caseCriteria(vectors, entry),
    )

    const verdict = validateSubmission(submissionOf(entry.input))

    assert.deepEqual(vectorVerdictOf(verdict), entry.expect)
    if (!verdict.accepted) {
      for (const failure of verdict.fields) assert.ok(failure.rule.length > 0, `field ${failure.field} names its rule`)
    }
  })
}
