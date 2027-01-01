// mgch_details_answer over the planned web/src/media/chat/details-answer.ts (plan section 2): `readDetailsAnswer` takes a
// Details read's 200 body as `unknown` and answers the `{ job, media }` answer or null when the body is not that shape,
// and `shownDetails` gives what the Details area shows from it. By the owner's answer to MGCH-R20-SF-1 the media records
// are the parent's media read, so a vector's media field `type` is the record's `media_type`. Cases whose read did not
// answer 200 (da-004 to da-006) are transport failures the client's read refuses before any body is read; they are
// observed in the browser by flow:mgch-details-failure (web/e2e/mgch/).
import { describe, expect, it } from 'vitest'
import { chatCaseCriteria, chatVectorTestName, loadChatVectors } from '../../test/mgch-spec'

interface KeyedText {
  key: string
}

interface ShownDetails {
  mode: string | KeyedText
  prompt: unknown
  negative_prompt?: unknown
  negativePrompt?: unknown
  size: { width: unknown; height: unknown }
  length_s?: unknown
  lengthS?: unknown
  durations_s?: unknown
  durationsS?: unknown
  seed: unknown
  steps: unknown
  workflow: { name: unknown; version: unknown }
  ignored_fields?: unknown
  ignoredFields?: unknown
}

type DetailsModule = {
  readDetailsAnswer?: (body: unknown) => unknown
  shownDetails?: (answer: never) => ShownDetails
}

type VectorAnswer = { status: number; body: unknown } | { no_answer: true }
type VectorExpect = { shows: Record<string, unknown> } | { error: string }

const PLANNED_MODULES = import.meta.glob<DetailsModule>('./details-answer.ts')
const vectors = loadChatVectors<{ answer: VectorAnswer }, VectorExpect>('mgch_details_answer')

async function plannedSeam(criteria: string): Promise<Required<DetailsModule>> {
  const load = PLANNED_MODULES['./details-answer.ts']
  expect(load, `${criteria}: the planned seam web/src/media/chat/details-answer.ts is missing`).toBeDefined()
  const seam = await load()
  expect(seam.readDetailsAnswer, `${criteria}: details-answer.ts has no exported function readDetailsAnswer`).toBeTypeOf('function')
  expect(seam.shownDetails, `${criteria}: details-answer.ts has no exported function shownDetails`).toBeTypeOf('function')
  return seam as Required<DetailsModule>
}

/** The body with each media record's vector field `type` spelled `media_type`, as the parent's media read answers. */
function asWireBody(body: unknown): unknown {
  if (body === null || typeof body !== 'object' || !Array.isArray((body as { media?: unknown }).media)) return body
  const media = (body as { media: Record<string, unknown>[] }).media.map(({ type, ...rest }) => ({ ...rest, media_type: type }))
  return { ...(body as Record<string, unknown>), media }
}

/** What Details shows, in the vector's spelling (the seam may spell its fields in camelCase). */
function inVectorSpelling(shown: ShownDetails): Record<string, unknown> {
  return {
    mode: typeof shown.mode === 'string' ? shown.mode : shown.mode.key,
    prompt: shown.prompt,
    negative_prompt: shown.negative_prompt ?? shown.negativePrompt ?? null,
    size: shown.size,
    length_s: shown.length_s ?? shown.lengthS ?? null,
    durations_s: shown.durations_s ?? shown.durationsS ?? null,
    seed: shown.seed,
    steps: shown.steps,
    workflow: { name: shown.workflow.name, version: shown.workflow.version },
    ignored_fields: shown.ignored_fields ?? shown.ignoredFields,
  }
}

const answered = vectors.cases.filter((entry) => 'status' in entry.input.answer && entry.input.answer.status === 200)

describe('mgch_details_answer (web)', () => {
  for (const entry of answered) {
    it(chatVectorTestName(vectors, entry), async () => {
      const seam = await plannedSeam(chatCaseCriteria(vectors, entry))
      const body = asWireBody((entry.input.answer as { body: unknown }).body)

      const answer = seam.readDetailsAnswer(body)

      if ('error' in entry.expect) {
        expect(answer, 'a malformed body is refused, so Details shows its inline error').toBeNull()
        return
      }
      expect(answer, 'the { job, media } answer is read').not.toBeNull()
      expect(inVectorSpelling(seam.shownDetails(answer as never))).toEqual(entry.expect.shows)
    })
  }
})
