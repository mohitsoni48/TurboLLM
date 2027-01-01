// flow:chef-extra-pass-figures, flow:chef-figures-without-extra-pass and vector chef_turn_figures (CHEF-C-099,
// CHEF-C-116), daemon half: the figures stored with a reply whose turn made an extra pass are those of the last round
// before it (prompt, cached and generated tokens, prompt and generation speed, the context used), by today's rules; the
// total time covers the whole turn. Driven through the real send and conversation routes on the engine-kind stub as
// `mlx`, which reports the scripted usage and timings and moves the test's clock by each request's duration. The base
// overwrites the round's usage and timings with the extra pass's. The figures row and its tooltip are read on the page
// by web/src/screens/chef-turn-figures.characterisation.test.tsx.
// Revision 18 (flow:chef-figures-silent-round, CHEF-C-099.7 to .9): when the last round reported neither usage nor
// timings and an extra pass ran, the reply keeps the extra pass's figures instead; revision 15's build keeps the silent
// round's zeros.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { chefCases } from './test-support/chef-vectors'
import { EngineKindDaemon, type StoredMessage } from './test-support/engine-kind-daemon'
import type { EngineReply, EngineStep, StubTimings, StubUsage } from './test-support/engine-kind-stub'

const WINDOW = 40960
const ROUND: EngineReply = {
  steps: [{ reasoning: 512 }],
  usage: { prompt_tokens: 900, completion_tokens: 512, cached_tokens: 800 },
  timings: { prompt_n: 100, predicted_n: 512, predicted_per_second: 42.0, prompt_per_second: 300.0 },
  durationMs: 12_200,
}
const EXTRA_PASS: EngineReply = {
  steps: [{ reasoning: 40 }],
  usage: { prompt_tokens: 950, completion_tokens: 40, cached_tokens: 900 },
  timings: { prompt_n: 50, predicted_n: 40, predicted_per_second: 20.0, prompt_per_second: 150.0 },
  durationMs: 2_000,
}

interface FiguresRound {
  /** null: the request reported no usage (revision 18's silent round, CHEF-C-099.7). */
  usage: { prompt_tokens: number; completion_tokens: number; cached_tokens?: number } | null
  timings: StubTimings | null
  duration_ms: number
}

interface FiguresInput {
  rounds: FiguresRound[]
  extra_pass: FiguresRound | null
}

interface FiguresExpect {
  prompt_tokens: number
  generated_tokens: number
  cached_tokens: number
  generation_tps: number | null
  prompt_tps: number | null
  context_used: number
  total_ms_at_least: number
  shown: string
}

/** Sends one turn on `replies` and returns the stored reply and the `done` frame's. */
async function turnFigures(t: Parameters<typeof EngineKindDaemon.boot>[0], replies: EngineReply[]): Promise<{ stored: StoredMessage; done: Record<string, unknown> | undefined; daemon: EngineKindDaemon; conv: string }> {
  const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: WINDOW })
  const conv = daemon.conversation()
  daemon.engine.next(...replies)
  const turn = await daemon.send(conv, 'hi')
  assert.equal(turn.errors.length, 0, `the turn ended without an error: ${JSON.stringify(turn.errors)}`)
  assert.equal(daemon.engine.requests.length, replies.length, `precondition: ${replies.length} requests`)
  return { stored: await daemon.lastReply(conv), done: turn.doneMessage, daemon, conv }
}

function asStubUsage(usage: NonNullable<FiguresRound['usage']>): StubUsage {
  return { prompt_tokens: usage.prompt_tokens, completion_tokens: usage.completion_tokens, ...(usage.cached_tokens !== undefined ? { cached_tokens: usage.cached_tokens } : {}) }
}

/** A vector round as a stub reply: a tool round when another round follows, else `last` (reasoning only when the extra
 *  pass runs after it, so the turn reaches it; text otherwise). */
function stubReply(round: FiguresRound, steps: EngineStep[]): EngineReply {
  return { steps, ...(round.usage ? { usage: asStubUsage(round.usage) } : {}), timings: round.timings, durationMs: round.duration_ms }
}

function repliesOf(input: FiguresInput): EngineReply[] {
  const replies = input.rounds.map((round, index) => {
    const isLast = index === input.rounds.length - 1
    const steps: EngineStep[] = !isLast ? [{ call: 'web_search', args: { query: `fox ${index}` } }] : input.extra_pass ? [{ reasoning: 5 }] : [{ text: 'Found.' }]
    return stubReply(round, steps)
  })
  if (input.extra_pass) replies.push(stubReply(input.extra_pass, [{ reasoning: 5 }]))
  return replies
}

/** A speed the vector gives as null is not shown: absent, or 0 (the figures row leaves out a speed that is not above 0). */
function assertSpeed(actual: unknown, expected: number | null, what: string): void {
  if (expected === null) assert.ok(!(typeof actual === 'number' && actual > 0), `${what} is not shown, got ${actual}`)
  else assert.equal(actual, expected, what)
}

describe('flow:chef-extra-pass-figures', () => {
  it('CHEF-C-099.1 a round reporting 900 prompt, 800 cached and 512 generated tokens and an extra pass reporting 950, 900 and 40: the reply stores 900+512 tokens and 800 cached', async (t) => {
    const { stored, done } = await turnFigures(t, [ROUND, EXTRA_PASS])

    assert.deepEqual(
      { promptTokens: stored.stats.promptTokens, genTokens: stored.stats.genTokens, cachedTokens: stored.stats.cachedTokens },
      { promptTokens: 900, genTokens: 512, cachedTokens: 800 },
    )
    const doneStats = (done?.stats ?? {}) as Record<string, unknown>
    assert.deepEqual({ promptTokens: doneStats.promptTokens, genTokens: doneStats.genTokens, cachedTokens: doneStats.cachedTokens }, { promptTokens: 900, genTokens: 512, cachedTokens: 800 }, 'the turn stream ends with the same figures')
  })

  it("CHEF-C-099.2 the generation speed stored is the round's 42.0 tok/s and the prompt speed its 300 tok/s, not the extra pass's 20.0 and 150", async (t) => {
    const { stored } = await turnFigures(t, [ROUND, EXTRA_PASS])

    assert.deepEqual({ tps: stored.stats.tps, promptTps: stored.stats.promptTps }, { tps: 42.0, promptTps: 300.0 })
  })

  it('CHEF-C-099.3 reading the chat again gives the same figures', async (t) => {
    const { stored, daemon, conv } = await turnFigures(t, [ROUND, EXTRA_PASS])

    const reread = await daemon.lastReply(conv)

    assert.deepEqual(reread.stats, stored.stats)
    assert.deepEqual({ promptTokens: reread.stats.promptTokens, genTokens: reread.stats.genTokens }, { promptTokens: 900, genTokens: 512 })
  })

  it("CHEF-C-099.4 the context used stored with the reply is the round's 900 + 512 = 1412, not 990, against the 40960 window", async (t) => {
    const { stored } = await turnFigures(t, [ROUND, EXTRA_PASS])

    assert.deepEqual({ ctxUsed: stored.stats.ctxUsed, ctxMax: stored.stats.ctxMax }, { ctxUsed: 1412, ctxMax: WINDOW })
  })

  it("CHEF-C-099.5 the total time stored is at least the round's and the extra pass's durations together, 14.2 s", async (t) => {
    const { stored } = await turnFigures(t, [ROUND, EXTRA_PASS])

    assert.ok(Number(stored.stats.totalMs) >= 14_200, `totalMs ${stored.stats.totalMs}`)
  })
})

/** flow:chef-figures-silent-round's round: reasoning only, ending its stream normally with no usage and no timings. */
const SILENT_ROUND: EngineReply = { steps: [{ reasoning: 300 }], timings: null, durationMs: 3_000 }
const SILENT_ROUND_EXTRA_PASS: EngineReply = { steps: [{ reasoning: 40 }], usage: { prompt_tokens: 950, completion_tokens: 40, cached_tokens: 900 }, timings: null, durationMs: 2_000 }
const TIMED_EXTRA_PASS: EngineReply = { ...SILENT_ROUND_EXTRA_PASS, timings: { prompt_n: 50, predicted_n: 40, predicted_per_second: 20.0, prompt_per_second: 150.0 } }

describe('flow:chef-figures-silent-round', () => {
  it("CHEF-C-099.7 a round that ends with no usage and no timings, then an extra pass reporting 950 prompt, 900 cached and 40 generated tokens: the reply stores and the turn stream ends with 950+40 tokens and 900 cached (tf-006)", async (t) => {
    const { stored, done } = await turnFigures(t, [SILENT_ROUND, SILENT_ROUND_EXTRA_PASS])

    const figures = (stats: Record<string, unknown>) => ({ promptTokens: stats.promptTokens, genTokens: stats.genTokens, cachedTokens: stats.cachedTokens })
    assert.deepEqual(figures(stored.stats), { promptTokens: 950, genTokens: 40, cachedTokens: 900 })
    assert.deepEqual(figures((done?.stats ?? {}) as Record<string, unknown>), { promptTokens: 950, genTokens: 40, cachedTokens: 900 }, 'the turn stream ends with the same figures')
    assert.ok(Number(stored.stats.totalMs) >= 5_000, `the total time covers the round and the extra pass: totalMs ${stored.stats.totalMs}`)
  })

  it("CHEF-C-099.8 the context used stored with that reply is computed from the extra pass's figures, 950 + 40 = 990, not 0, against the 40960 window", async (t) => {
    const { stored } = await turnFigures(t, [SILENT_ROUND, SILENT_ROUND_EXTRA_PASS])

    assert.deepEqual({ ctxUsed: stored.stats.ctxUsed, ctxMax: stored.stats.ctxMax }, { ctxUsed: 990, ctxMax: WINDOW })
  })

  it('CHEF-C-099.9 reading the chat again gives the same figures', async (t) => {
    const { stored, daemon, conv } = await turnFigures(t, [SILENT_ROUND, SILENT_ROUND_EXTRA_PASS])

    const reread = await daemon.lastReply(conv)

    assert.deepEqual(reread.stats, stored.stats)
    assert.deepEqual({ promptTokens: reread.stats.promptTokens, genTokens: reread.stats.genTokens, cachedTokens: reread.stats.cachedTokens, ctxUsed: reread.stats.ctxUsed }, { promptTokens: 950, genTokens: 40, cachedTokens: 900, ctxUsed: 990 })
  })

  it("CHEF-C-099.7 when the extra pass after a silent round also reports timings, the reply keeps its speeds too: 20.0 tok/s and 150 tok/s prefill (tf-007)", async (t) => {
    const { stored } = await turnFigures(t, [SILENT_ROUND, TIMED_EXTRA_PASS])

    assert.deepEqual(
      { promptTokens: stored.stats.promptTokens, genTokens: stored.stats.genTokens, tps: stored.stats.tps, promptTps: stored.stats.promptTps },
      { promptTokens: 950, genTokens: 40, tps: 20.0, promptTps: 150.0 },
    )
    assert.ok(Number(stored.stats.totalMs) >= 5_000, `totalMs ${stored.stats.totalMs}`)
  })
})

describe('flow:chef-figures-without-extra-pass (characterisation)', () => {
  it("CHEF-C-099.6 a turn with no extra pass stores its last round's figures, as today (tf-002)", async (t) => {
    const toolRound: EngineReply = { steps: [{ call: 'web_search', args: { query: 'fox' } }], usage: { prompt_tokens: 600, completion_tokens: 30, cached_tokens: 0 }, durationMs: 1_000 }
    const answer: EngineReply = { ...ROUND, steps: [{ text: 'Found.' }] }

    const { stored } = await turnFigures(t, [toolRound, answer])

    assert.deepEqual(
      { promptTokens: stored.stats.promptTokens, genTokens: stored.stats.genTokens, cachedTokens: stored.stats.cachedTokens, tps: stored.stats.tps, promptTps: stored.stats.promptTps, ctxUsed: stored.stats.ctxUsed },
      { promptTokens: 900, genTokens: 512, cachedTokens: 800, tps: 42.0, promptTps: 300.0, ctxUsed: 1412 },
    )
  })
})

/** Cases a chat turn cannot reach through the daemon, reported as spec feedback rather than asserted red or weakened.
 *  tf-011: a silent round with no extra pass must stream visible text (else the extra pass runs), and today's figures
 *  count that text's streamed pieces as generated tokens when no usage came (reply-stats.ts `outputPieces`), so the
 *  daemon stores `0+1 tokens`, not the vector's `0+0` (CHEF-R18-TA-SF-1). */
const UNREACHABLE_CASES: Record<string, string> = {
  'tf-011': 'CHEF-R18-TA-SF-1: a silent round with no extra pass streams its answer, whose pieces today count as generated tokens',
}

describe('vector chef_turn_figures', () => {
  for (const c of chefCases<FiguresInput, FiguresExpect>('chef_turn_figures')) {
    const criterion = c.input.extra_pass ? 'CHEF-C-116' : 'CHEF-C-099.6'
    const todo = UNREACHABLE_CASES[c.id]
    it(`${criterion} vector:chef_turn_figures/${c.id} ${c.note}`, todo ? { todo } : {}, async (t) => {
      const { stored } = await turnFigures(t, repliesOf(c.input))

      const stats = stored.stats
      assert.deepEqual(
        { prompt: stats.promptTokens, generated: stats.genTokens, cached: stats.cachedTokens, contextUsed: stats.ctxUsed },
        { prompt: c.expect.prompt_tokens, generated: c.expect.generated_tokens, cached: c.expect.cached_tokens, contextUsed: c.expect.context_used },
      )
      assertSpeed(stats.tps, c.expect.generation_tps, 'the generation speed')
      assertSpeed(stats.promptTps, c.expect.prompt_tps, 'the prompt speed')
      assert.ok(Number(stats.totalMs) >= c.expect.total_ms_at_least, `totalMs ${stats.totalMs} is at least ${c.expect.total_ms_at_least}`)
      assert.equal(`${stats.promptTokens}+${stats.genTokens} tokens`, c.expect.shown)
    })
  }
})
