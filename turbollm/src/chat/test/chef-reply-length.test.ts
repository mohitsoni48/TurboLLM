// flow:chef-reply-length-context, flow:chef-reply-length-vision, flow:chef-reply-not-cut-short,
// contract:chef-reply-length-field and the engine table of inspect:chef-short-default-kinds (CHEF-C-097, CHEF-C-114).
// On a short-default engine with no explicit max tokens, every request of a chat conversation turn (each tool round,
// Research round and the extra pass; send, continue, regenerate and edit) asks for the context window minus the
// daemon's estimate of that request's prompt, raised to value:chef.reply.min_tokens and, since revision 18, lowered to
// value:chef.reply.max_tokens. The short-default kinds are mlx and mlx-vlm (owner's decision at plan review);
// llama-server, rapid-mlx and koboldcpp keep today's request, as does a turn on a linked host's model. Revision 15's
// build asks for the window minus the estimate with no ceiling, so on a 40960 window it asks for far more than 8192.
// Revision 18 retired CHEF-C-097.1 (replaced by CHEF-C-097.8 and .9) and CHEF-C-097.3 and .4 (replaced by CHEF-C-097.10
// to .12).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { chefValue } from './test-support/chef-vectors'
import { EngineKindDaemon, LINKED_MODEL } from './test-support/engine-kind-daemon'
import { noisyPngDataUrl } from './test-support/noisy-png'
import { plannedExport, plannedModule } from './test-support/planned-module'
import { askedLength, type ContextRuleBounds, contextLengthFor, promptEstimate, textEstimatedAt, toolTurnBodies } from './test-support/reply-length-turns'

const WINDOW = 40960
const SMALL_WINDOW = 4096
const MIN_TOKENS = chefValue('chef.reply.min_tokens')
const MAX_TOKENS = chefValue('chef.reply.max_tokens')
const BOUNDS: ContextRuleBounds = { minimum: MIN_TOKENS, ceiling: MAX_TOKENS }
/** The kinds the owner marked short-default at plan review (CHEF-C-114 Assumption). */
const MARKED_KINDS = ['mlx', 'mlx-vlm'] as const
/** Kinds the owner left unmarked: rapid-mlx (32768 default), llama-server (runs to the context), koboldcpp (unverified). */
const UNMARKED_KINDS = ['llama-server', 'rapid-mlx', 'koboldcpp'] as const

/** Asserts that every request from `from` on asks for the context rule's length for its own body. */
async function assertContextRule(daemon: EngineKindDaemon, from: number, window: number): Promise<void> {
  const bodies = daemon.engine.bodies().slice(from)
  assert.ok(bodies.length > 0, 'the turn sent a request')
  for (const [index, body] of bodies.entries()) {
    const asked = askedLength(body)
    assert.notEqual(asked, null, `request ${from + index} names a reply length (the base names none)`)
    assert.equal(asked, await contextLengthFor(body, window, BOUNDS), `request ${from + index} asks for the window minus its own prompt estimate, within the minimum and the ceiling`)
  }
}

describe('flow:chef-reply-length-context', () => {
  it('CHEF-C-097.8 on mlx with a 40960 window, Settings 0 and no chat value, a send asks for value:chef.reply.max_tokens (rl-007)', async (t) => {
    const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: WINDOW })
    const conv = daemon.conversation()
    daemon.engine.next({ steps: [{ text: 'Hello' }] })

    await daemon.send(conv, 'hi')

    const [body] = daemon.engine.bodies()
    assert.ok(WINDOW - (await promptEstimate(body)) > MAX_TOKENS, 'precondition: the window minus the estimate is above the ceiling')
    assert.equal(askedLength(body), MAX_TOKENS)
    assert.equal((await daemon.lastReply(conv)).stats.ctxMax, WINDOW, "the window is the one the reply's context meter shows")
  })

  it('CHEF-C-097.2 with a 4096 window and a prompt estimated at about 3000 tokens, the request asks for value:chef.reply.min_tokens (rl-008)', async (t) => {
    const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: SMALL_WINDOW })
    const conv = daemon.conversation()
    daemon.engine.next({ steps: [{ text: 'Short.' }] })

    await daemon.send(conv, await textEstimatedAt(3000))

    const [body] = daemon.engine.bodies()
    assert.equal(askedLength(body), MIN_TOKENS)
    assert.ok(SMALL_WINDOW - (await promptEstimate(body)) < MIN_TOKENS, 'precondition: the window minus the estimate is under the minimum')
  })

  it('CHEF-C-097.12 with a 40960 window, the second request of a tool round turn and the extra pass each ask for value:chef.reply.max_tokens (rl-012, rl-013)', async (t) => {
    const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: WINDOW })
    const conv = daemon.conversation()

    const [, second, extraPass] = await toolTurnBodies(daemon, conv, 'find a fox')

    assert.deepEqual([askedLength(second), askedLength(extraPass)], [MAX_TOKENS, MAX_TOKENS])
  })

  it('CHEF-C-097 continue, regenerate and edit-and-resend turns on mlx each ask for the context rule on their own prompt, at most value:chef.reply.max_tokens', async (t) => {
    const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: WINDOW })
    const conv = daemon.conversation()
    daemon.engine.next({ steps: [{ text: 'Hello' }] })
    await daemon.send(conv, 'hi')

    let from = daemon.engine.requests.length
    daemon.engine.next({ steps: [{ text: 'More.' }] })
    await daemon.continueReply(conv)
    await assertContextRule(daemon, from, WINDOW)

    from = daemon.engine.requests.length
    daemon.engine.next({ steps: [{ text: 'Again.' }] })
    await daemon.regenerate(conv, (await daemon.lastReply(conv)).id)
    await assertContextRule(daemon, from, WINDOW)

    from = daemon.engine.requests.length
    const question = (await daemon.messages(conv)).find((m) => m.role === 'user')
    assert.ok(question, 'precondition: the chat holds the question')
    daemon.engine.next({ steps: [{ text: 'Red.' }] })
    await daemon.editAndResend(conv, question.id, 'hi, red fox')
    await assertContextRule(daemon, from, WINDOW)
  })

  it('CHEF-C-097 each round of a Research turn, the confidence loop search included, asks for the context rule on its own prompt, at most value:chef.reply.max_tokens', async (t) => {
    const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: WINDOW })
    const conv = daemon.conversation({ toolPolicy: 'force_web_search' })
    daemon.engine.next(
      { steps: [{ call: 'web_search', args: { query: 'fox height' } }] },
      { steps: [{ text: '40 cm [confidence: 0.4]' }] },
      { steps: [{ call: 'web_search', args: { query: 'fox shoulder height' } }] },
      { steps: [{ text: '35 to 50 cm [confidence: 0.9]' }] },
    )

    await daemon.send(conv, 'how tall is a fox')

    assert.equal(daemon.engine.requests.length, 4, 'precondition: two searches and two answers')
    await assertContextRule(daemon, 0, WINDOW)
  })
})

describe('flow:chef-reply-length-vision', () => {
  it('CHEF-C-097.13 on mlx-vlm with a 40960 window, Settings 0 and no chat value, a send with an attached 512 by 512 picture asks for value:chef.reply.max_tokens under max_tokens; the next send asks for the same (rl-028)', async (t) => {
    const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx-vlm', contextWindow: WINDOW })
    const conv = daemon.conversation()
    daemon.engine.next({ steps: [{ text: 'A fox.' }] }, { steps: [{ reasoning: 30 }, { text: 'Still a fox.' }] })

    const seen = await daemon.send(conv, 'what is in this picture?', { images: [noisyPngDataUrl(512, 512)] })
    const plain = await daemon.send(conv, 'and now?')

    assert.equal(seen.errors.length + plain.errors.length, 0, `the turns ended without an error: ${JSON.stringify([...seen.errors, ...plain.errors])}`)
    const [seenBody, plainBody] = daemon.engine.bodies()
    const parts = (seenBody.messages as { role: string; content: unknown }[]).filter((m) => m.role === 'user').flatMap((m) => (Array.isArray(m.content) ? m.content : []))
    assert.ok(parts.some((part) => (part as { type?: string }).type === 'image_url'), 'precondition: the request holds the picture as an image part')
    assert.deepEqual([askedLength(seenBody), askedLength(plainBody)], [MAX_TOKENS, MAX_TOKENS])
  })
})

describe('flow:chef-reply-not-cut-short', () => {
  it('CHEF-C-097.5 with a stub that ends a reply at 512 tokens when no length is asked, a model that reasons for 600 tokens then answers "Hello" gives the reply "Hello"', async (t) => {
    const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: WINDOW, defaultCap: 512 })
    const conv = daemon.conversation()
    const reasonThenAnswer = { steps: [{ reasoning: 600 }, { text: 'Hello' }] }
    daemon.engine.next(reasonThenAnswer, reasonThenAnswer)

    await daemon.send(conv, 'Say hello')

    const [first] = daemon.engine.requests
    assert.notEqual(first.finish, 'length', `the stub did not end the reply at its 512 default (${first.streamedTokens} tokens streamed)`)
    assert.equal((await daemon.lastReply(conv)).content, 'Hello')
    assert.equal(askedLength(first.body), MAX_TOKENS, 'the first request asks for value:chef.reply.max_tokens: 40960 minus a short prompt is above the ceiling')
    assert.equal(daemon.engine.requests.length, 1, 'no extra pass ran')
  })
})

describe('contract:chef-reply-length-field', () => {
  for (const kind of MARKED_KINDS) {
    it(`CHEF-C-097.7 on ${kind} the asked length goes under max_tokens, the key the base uses for ${kind} with Settings 1000, and the stub that reads only that key ends the reply by it`, async (t) => {
      const daemon = await EngineKindDaemon.boot(t, { kind, contextWindow: WINDOW, settingsMax: 1000, defaultCap: 512 })
      const conv = daemon.conversation()
      daemon.engine.next({ steps: [{ text: 'ok' }] })
      await daemon.send(conv, 'with Settings 1000')
      const settingsKeys = lengthKeys(daemon.engine.bodies()[0])

      daemon.setSettingsMax(0)
      daemon.engine.next({ steps: [{ reasoning: 600 }, { text: 'ok' }] })
      await daemon.send(conv, 'with Settings 0')

      const asked = daemon.engine.requests[1]
      assert.deepEqual(settingsKeys, ['max_tokens'], `precondition: the base sends Settings 1000 to ${kind} as max_tokens`)
      assert.deepEqual(lengthKeys(asked.body), settingsKeys, 'the asked length is sent under that key and only that key')
      assert.notEqual(asked.finish, 'length', 'the stub ended the reply by the asked length, not its default cap')
      assert.equal((await daemon.lastReply(conv)).content, 'ok')
    })
  }
})

describe('inspect:chef-short-default-kinds (CHEF-C-114)', () => {
  for (const kind of MARKED_KINDS) {
    it(`CHEF-C-114 ${kind} is marked short-default (owner's decision): a send with no explicit max tokens asks for a context length`, async (t) => {
      const daemon = await EngineKindDaemon.boot(t, { kind, contextWindow: WINDOW })
      daemon.engine.next({ steps: [{ text: 'Hello' }] })

      await daemon.send(daemon.conversation(), 'hi')

      await assertContextRule(daemon, 0, WINDOW)
    })
  }

  for (const kind of UNMARKED_KINDS) {
    it(`CHEF-C-114 ${kind} is not marked: a send with no explicit max tokens names no reply length, as today (rl-005)`, async (t) => {
      const daemon = await EngineKindDaemon.boot(t, { kind, contextWindow: WINDOW })
      daemon.engine.next({ steps: [{ text: 'Hello' }] })

      await daemon.send(daemon.conversation(), 'hi')

      assert.deepEqual(lengthKeys(daemon.engine.bodies()[0]), [])
    })
  }

  it('CHEF-C-114 a turn on a linked host\'s model keeps today\'s request: the host\'s engine is asked for no reply length (rl-017)', async (t) => {
    const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: WINDOW })
    daemon.host.next({ steps: [{ text: 'Hello from the host' }] })

    const turn = await daemon.send(daemon.conversation(), 'hi', { model: LINKED_MODEL })

    assert.equal(turn.errors.length, 0, `the turn ended without an error: ${JSON.stringify(turn.errors)}`)
    assert.equal(daemon.host.requests.length, 1, 'precondition: the turn ran on the linked host')
    assert.equal(daemon.engine.requests.length, 0, 'precondition: not on the local engine')
    assert.deepEqual(lengthKeys(daemon.host.bodies()[0]), [])
  })

  it('CHEF-C-114 the daemon\'s engine table marks exactly mlx and mlx-vlm among the chat engine kinds (isShortDefaultEngineKind, plan section 0.3)', async () => {
    const catalog = await plannedModule<Record<string, unknown>>(new URL('../../engines/catalog.ts', import.meta.url), '0.3')
    const isShortDefault = plannedExport<(kind: string) => boolean>(catalog, 'isShortDefaultEngineKind', '0.3')
    const kinds = ['mlx', 'mlx-vlm', 'rapid-mlx', 'llama-server', 'llamafile', 'koboldcpp', 'litert-lm', 'vllm', 'sglang', 'turbollm-sdk', 'strata']

    assert.deepEqual(kinds.filter((kind) => isShortDefault(kind)), ['mlx', 'mlx-vlm'])
  })
})

/** The reply length keys a body names. */
function lengthKeys(body: Record<string, unknown>): string[] {
  return ['max_tokens', 'max_completion_tokens', 'max_new_tokens', 'n_predict'].filter((key) => key in body)
}
