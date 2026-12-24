// characterisation: flow:chef-extra-pass-figures, the page half (CHEF-C-099, CHEF-C-116). The page shows a finished
// reply's stored figures as today (StatsRow): CHEF-C-116 changes which figures the daemon stores, not how the page
// shows them. The real app at a chat holding a reply with the figures each chef_turn_figures case expects stored shows
// that case's `shown` text, its speeds and cached share, and the context use in the row's tooltip, also when the chat
// is opened again. The daemon half, which fails until the extra pass keeps the round's figures, is
// src/chat/test/chef-turn-figures.test.ts. Passes on the base.
import { closeChatApp, openChatApp } from '../test/mgch-chat-app'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { messageWire } from '../test/mgch-chat-daemon'
import { CHAT, chatWith, chefCases, figuresOf, findReply, REPLY, ROUND_FIGURES } from '../test/chef-reply-scene'

vi.setConfig({ testTimeout: 60_000 })

afterEach(() => closeChatApp())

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

/** The stored reply holding a case's expected figures, as the daemon writes them. */
function replyWithFigures(expected: FiguresExpect) {
  const stats = {
    ...ROUND_FIGURES,
    promptTokens: expected.prompt_tokens,
    genTokens: expected.generated_tokens,
    cachedTokens: expected.cached_tokens,
    tps: expected.generation_tps ?? 0,
    promptTps: expected.prompt_tps ?? 0,
    ctxUsed: expected.context_used,
    totalMs: expected.total_ms_at_least,
  }
  return messageWire(CHAT, REPLY, 2, 'assistant', 'Foxes are small canids.', { reasoning: 'Let me think.', stats })
}

/** What the figures row shows and its tooltip. */
async function shownFigures(): Promise<{ text: string; tooltip: string }> {
  const row = figuresOf(await findReply())
  return { text: (row.textContent ?? '').replace(/\s+/g, ' ').trim(), tooltip: row.getAttribute('title') ?? '' }
}

/** The parts the row shows for `expected`, in today's format. */
function expectedParts(expected: FiguresExpect): string[] {
  const parts = [expected.shown, `${(expected.total_ms_at_least / 1000).toFixed(1)}s total`]
  if (expected.generation_tps) parts.push(`${expected.generation_tps.toFixed(1)} tok/s`)
  if (expected.prompt_tps) parts.push(`${expected.prompt_tps.toFixed(0)} tok/s prefill`)
  if (expected.cached_tokens > 0) parts.push(`${expected.cached_tokens} cached (${Math.round((expected.cached_tokens / expected.prompt_tokens) * 100)}%)`)
  return parts
}

describe('flow:chef-extra-pass-figures (page half, characterisation)', () => {
  it('CHEF-C-099.1 CHEF-C-099.2 CHEF-C-099.4 the figures row shows the kept round figures, its speeds and cached share, and the context use in its tooltip, also when opened again', async () => {
    const expected = chefCases<unknown, FiguresExpect>('chef_turn_figures')[0].expect
    const messages = chatWith(replyWithFigures(expected))
    await openChatApp(`/chat/${CHAT}`, {}, (daemon) => daemon.addConversation(CHAT, messages))
    const first = await shownFigures()
    closeChatApp()
    await openChatApp(`/chat/${CHAT}`, {}, (daemon) => daemon.addConversation(CHAT, messages))

    const again = await shownFigures()

    for (const part of expectedParts(expected)) expect(first.text).toContain(part)
    expect(first.text).toContain('900+512 tokens')
    expect(first.tooltip).toContain(`Context: ${expected.context_used} / ${ROUND_FIGURES.ctxMax}`)
    expect(again).toEqual(first)
  })

  for (const vector of chefCases<unknown, FiguresExpect>('chef_turn_figures')) {
    it(`CHEF-C-099 vector:chef_turn_figures/${vector.id} ${vector.note} (page shows the stored figures)`, async () => {
      await openChatApp(`/chat/${CHAT}`, {}, (daemon) => daemon.addConversation(CHAT, chatWith(replyWithFigures(vector.expect))))

      const shown = await shownFigures()

      for (const part of expectedParts(vector.expect)) expect(shown.text).toContain(part)
      if (vector.expect.generation_tps === null) expect(shown.text, 'no generation speed is shown').not.toMatch(/tok\/s(?! prefill)/)
      expect(shown.tooltip).toContain(`Context: ${vector.expect.context_used} / ${ROUND_FIGURES.ctxMax}`)
    })
  }
})
