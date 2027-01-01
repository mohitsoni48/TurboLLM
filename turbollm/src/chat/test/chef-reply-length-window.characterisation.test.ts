// characterisation: flow:chef-reply-length-context on a 12288 window (CHEF-C-097.9, CHEF-C-097.10, CHEF-C-097.11,
// CHEF-C-114). When 12288 minus a request's own prompt estimate lies between value:chef.reply.min_tokens and
// value:chef.reply.max_tokens, the request asks for exactly that difference: the send, a tool round turn's second
// request (the tool result and the tool definitions) and the extra pass (no tool definitions). Revision 15's build
// already does so, as checks.md's Feasibility notes say, so these pin today's per-request rule: revision 18's ceiling
// must lower only a length above value:chef.reply.max_tokens. Each estimate is checked to lie between 4096 and 10240
// before it is judged; a body outside is a harness error.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { chefValue } from './test-support/chef-vectors'
import { EngineKindDaemon } from './test-support/engine-kind-daemon'
import { askedLength, promptEstimate, textEstimatedAt, toolTurnBodies } from './test-support/reply-length-turns'

const MID_WINDOW = 12288
const MIN_TOKENS = chefValue('chef.reply.min_tokens')
const MAX_TOKENS = chefValue('chef.reply.max_tokens')
/** checks.md: each estimate on the 12288 window lies between 4096 and 10240, so 12288 minus it lies between the
 *  minimum and the ceiling and the context rule is neither raised nor lowered. */
const MID_ESTIMATE = { low: MID_WINDOW - MAX_TOKENS, high: MID_WINDOW - MIN_TOKENS }

/** Fails as a harness error when a body's estimate on the 12288 window would let the minimum or the ceiling decide. */
async function assertMidEstimate(body: Record<string, unknown>, what: string): Promise<number> {
  const estimate = await promptEstimate(body)
  assert.ok(estimate > MID_ESTIMATE.low && estimate < MID_ESTIMATE.high, `harness: ${what}'s estimate ${estimate} lies between ${MID_ESTIMATE.low} and ${MID_ESTIMATE.high}`)
  return estimate
}

describe('flow:chef-reply-length-context, 12288 window (characterisation)', () => {
  it('CHEF-C-097.9 with a 12288 window and a prompt estimated at about 5000 tokens, a send asks for 12288 minus the estimate of its prompt (rl-022)', async (t) => {
    const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: MID_WINDOW })
    const conv = daemon.conversation()
    daemon.engine.next({ steps: [{ text: 'Mid.' }] })

    await daemon.send(conv, await textEstimatedAt(5000))

    const [body] = daemon.engine.bodies()
    const estimate = await assertMidEstimate(body, 'the send')
    assert.equal(askedLength(body), MID_WINDOW - estimate)
  })

  it('CHEF-C-097.10 with a 12288 window, a tool round turn asks, in its second request, for the window minus the estimate of that request, which holds the tool result and the tool definitions (rl-026)', async (t) => {
    const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: MID_WINDOW })
    const conv = daemon.conversation()

    const [first, second] = await toolTurnBodies(daemon, conv, await textEstimatedAt(5000))

    assert.ok(Array.isArray(second.tools) && second.tools.length > 0, 'precondition: the second request offers the tool definitions')
    assert.ok(JSON.stringify(second.messages).includes('foxes are small canids'), 'precondition: the second request holds the tool result')
    const estimate = await assertMidEstimate(second, 'the second request')
    assert.notEqual(estimate, await promptEstimate(first), "precondition: the second request's estimate differs from the first's")
    assert.equal(askedLength(second), MID_WINDOW - estimate)
  })

  it('CHEF-C-097.11 with a 12288 window, the extra pass asks for the window minus the estimate of its own prompt, which carries no tool definitions (rl-027)', async (t) => {
    const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: MID_WINDOW })
    const conv = daemon.conversation()

    const [, , extraPass] = await toolTurnBodies(daemon, conv, await textEstimatedAt(5000))

    assert.equal(Array.isArray(extraPass.tools) && extraPass.tools.length > 0, false, 'precondition: the extra pass sends no tool definitions')
    const estimate = await assertMidEstimate(extraPass, 'the extra pass')
    assert.equal(askedLength(extraPass), MID_WINDOW - estimate)
  })

})
