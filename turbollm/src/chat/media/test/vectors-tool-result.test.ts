// mgch_tool_result over the planned domain/tool-result.ts: the structured result a generate call returns to the
// model, built from the parent's job record (with its media items) or from a refusal. The result is the JSON the
// model reads, so it is compared in the vector's own snake_case spelling.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../../media/test/test-support/seam'
import { chatCaseCriteria, chatVectorTestName, loadChatVectors } from './test-support/chat-vectors'

/** A job that ended, as the parent's job record and media reads describe it. */
interface EndedJob {
  id: string
  state: 'done' | 'failed' | 'cancelled' | 'interrupted'
  workflow?: { name: string; version: string }
  resolved?: Record<string, unknown>
  media?: { id: string; type: string; width: number; height: number; duration_s?: number }[]
  category?: string
  reason?: string
}

/** A submission the parent (or the chat's own checks) refused: no job exists. */
interface GenerateRefusal {
  category: string
  reason: string
  fields?: string[]
}

type GenerateOutcome = { job: EndedJob } | { refusal: GenerateRefusal }
type ToolResultFor = (outcome: GenerateOutcome) => Record<string, unknown>

const vectors = loadChatVectors<GenerateOutcome, Record<string, unknown>>('mgch_tool_result')

for (const entry of vectors.cases) {
  test(chatVectorTestName(vectors, entry), async () => {
    const toolResultFor = await seamFunction<ToolResultFor>('chat/media/domain/tool-result.ts', 'toolResultFor', chatCaseCriteria(vectors, entry))

    assert.deepEqual(toolResultFor(entry.input), entry.expect)
  })
}
