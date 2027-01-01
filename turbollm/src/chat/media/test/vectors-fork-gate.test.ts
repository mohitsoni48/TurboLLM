// mgch_fork_gate over the planned domain/fork-gate.ts: Fork from here is refused only while the model streams text
// into that reply; a forced reply whose job runs and a tool reply parked on its job may be forked, and the fork's
// copy is never resumed by the model.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../../media/test/test-support/seam'
import { chatCaseCriteria, chatVectorTestName, loadChatVectors } from './test-support/chat-vectors'
import { withSnakeCaseKeys } from './test-support/domain-vector-keys'

interface ForkedReply {
  origin: 'forced' | 'tool' | 'text'
  isStreamingText: boolean
  jobState: string | null
}

interface ForkVerdict {
  allowed: boolean
  refusal: 'generation_in_flight' | null
  modelContinuesInFork: boolean
}

type ForkGate = (reply: ForkedReply) => ForkVerdict

interface ReplyInput {
  origin: 'forced' | 'tool' | 'text'
  is_streaming_text: boolean
  job_state: string | null
}

const vectors = loadChatVectors<{ reply: ReplyInput }, Record<string, unknown>>('mgch_fork_gate')

for (const entry of vectors.cases) {
  test(chatVectorTestName(vectors, entry), async () => {
    const forkGate = await seamFunction<ForkGate>('chat/media/domain/fork-gate.ts', 'forkGate', chatCaseCriteria(vectors, entry))
    const { origin, is_streaming_text, job_state } = entry.input.reply

    assert.deepEqual(withSnakeCaseKeys({ ...forkGate({ origin, isStreamingText: is_streaming_text, jobState: job_state }) }), entry.expect)
  })
}
