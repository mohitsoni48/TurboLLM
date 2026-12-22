// mgch_leading_token over the planned domain/send-route.ts: what a leading `/token` and an `@` mention turn on, given
// the skills that exist. `/image` and `/video` win over skills with those IDs and stay in the text; another leading
// `/<skill-id>` keeps today's behaviour (turns the skill on, the token is stripped); `@<skill-id>` stays in the text.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../../media/test/test-support/seam'
import { chatCaseCriteria, chatVectorTestName, loadChatVectors } from './test-support/chat-vectors'
import { withSnakeCaseKeys } from './test-support/domain-vector-keys'

interface LeadingToken {
  command: 'image' | 'video' | null
  skillsTurnedOn: string[]
  text: string
}

type ReadLeadingToken = (text: string, skillIds: readonly string[]) => LeadingToken

const vectors = loadChatVectors<{ text: string; skill_ids: string[] }, Record<string, unknown>>('mgch_leading_token')

for (const entry of vectors.cases) {
  test(chatVectorTestName(vectors, entry), async () => {
    const readLeadingToken = await seamFunction<ReadLeadingToken>('chat/media/domain/send-route.ts', 'readLeadingToken', chatCaseCriteria(vectors, entry))
    const token = readLeadingToken(entry.input.text, entry.input.skill_ids)

    assert.deepEqual(withSnakeCaseKeys({ ...token }), entry.expect)
  })
}
