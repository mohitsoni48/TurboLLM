// mgch_setup_card over the planned domain/setup-card.ts: which failure categories of a submission make an inline
// setup card (with its message key, settings link and Retry), and what the generation panel shows for each backend
// availability (a setup card and Generate disabled, or Generate enabled). Message and action are string keys; the
// clients turn them into text.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../../media/test/test-support/seam'
import { chatCaseCriteria, chatVectorTestName, loadChatVectors } from './test-support/chat-vectors'
import { withSnakeCaseKeys } from './test-support/domain-vector-keys'

/** A reply's setup card for a refused or failed submission; only `{setupCard: false}` when the category makes none. */
type FailureSetupCard = { setupCard: false } | { setupCard: true; message: string; action: string | null; retry: boolean }

/** The panel for one availability: Generate enabled, or a setup card and Generate disabled. */
type PanelSetup = { setupCard: false; generateEnabled: true } | { setupCard: true; generateEnabled: false; message: string; action: string | null }

type SetupCardForFailure = (category: string) => FailureSetupCard
type SetupCardForAvailability = (availability: string) => PanelSetup

const vectors = loadChatVectors<{ category?: string; availability?: string }, Record<string, unknown>>('mgch_setup_card')

async function setupCardFor(input: { category?: string; availability?: string }, criterion: string): Promise<Record<string, unknown>> {
  if (input.category !== undefined) {
    const setupCardForFailure = await seamFunction<SetupCardForFailure>('chat/media/domain/setup-card.ts', 'setupCardForFailure', criterion)
    return withSnakeCaseKeys({ ...setupCardForFailure(input.category) })
  }
  assert.ok(input.availability !== undefined, 'a setup card case names a category or an availability')
  const setupCardForAvailability = await seamFunction<SetupCardForAvailability>('chat/media/domain/setup-card.ts', 'setupCardForAvailability', criterion)
  return withSnakeCaseKeys({ ...setupCardForAvailability(input.availability) })
}

for (const entry of vectors.cases) {
  test(chatVectorTestName(vectors, entry), async () => {
    assert.deepEqual(await setupCardFor(entry.input, chatCaseCriteria(vectors, entry)), entry.expect)
  })
}
