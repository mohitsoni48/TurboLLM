// mgap_held_wire over domain/held-wire.ts heldRequestPlan (plan section 2): whether a /v1 text request is held while
// the chat model is swapped out, and how its stream opens and is kept alive. The decision columns are judged here; the
// `end` column (reply after the reload, reload_failed, dropped) is observed on the daemon (held-*.test.ts).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { apiCaseCriteria, apiVectorTestName, loadApiVectors, MGAP_VALUES } from './test-support/gateway-spec'

type HeldRoute = 'chat_completions' | 'messages' | 'embeddings'

interface HeldInput {
  route: HeldRoute
  stream: boolean
  gpu: 'free' | 'queue_running' | 'queue_reloading' | 'gate_node' | 'queue_drained_gate_node'
  target: 'swapped_model' | 'other_local_model' | 'linked_machine'
  may_load_models: boolean
  then: string
}

interface HeldExpect {
  held: boolean
  opened_at_once: boolean
  opening_events: string[]
  keepalive: 'comment' | 'ping' | null
  max_keepalive_gap_s: number | null
}

interface HeldPlan {
  held: boolean
  opensAtOnce: boolean
  openingEvents: string[]
  keepalive: 'comment' | 'ping' | null
}

type HeldRequestPlan = (input: { route: HeldRoute; stream: boolean; swappedOut: boolean; targetIsLocal: boolean }) => HeldPlan

const vectors = loadApiVectors<HeldInput, HeldExpect>('mgap_held_wire')

for (const entry of vectors.cases) {
  test(apiVectorTestName(vectors, entry), async () => {
    const criteria = apiCaseCriteria(vectors, entry)
    const heldRequestPlan = await seamFunction<HeldRequestPlan>('media/api/domain/held-wire.ts', 'heldRequestPlan', criteria)
    const { route, stream, gpu, target } = entry.input
    const { held, opened_at_once, opening_events, keepalive, max_keepalive_gap_s } = entry.expect

    const plan = heldRequestPlan({ route, stream, swappedOut: gpu !== 'free', targetIsLocal: target !== 'linked_machine' })

    assert.deepEqual(
      { held: plan.held, opensAtOnce: plan.opensAtOnce, openingEvents: plan.openingEvents, keepalive: plan.keepalive },
      { held, opensAtOnce: opened_at_once, openingEvents: opening_events, keepalive },
      `${criteria}: ${route} stream=${stream} gpu=${gpu} target=${target}`,
    )
    // The keep-alive cadence is value:mgap.keepalive_s wherever the vector asks for one.
    if (max_keepalive_gap_s !== null) assert.equal(max_keepalive_gap_s, MGAP_VALUES.keepaliveS, `${criteria}: vector cadence`)
  })
}
