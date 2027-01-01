// characterisation: flow:chef-empty-reply-notice's history half and vector chef_history_reply (CHEF-C-098.12,
// CHEF-C-098.13, CHEF-C-115). A reply that ended with no answer is stored with empty content, so the next turn's engine
// request holds it as today's history builder (chat-compaction.ts buildEngineMessages) holds any past reply: with
// preserve-thinking off its content alone, "" here; with it on (a new chat's default) its non-blank reasoning folded in
// ahead of the content as "<think>\n{reasoning}\n</think>\n\n{content}". No sentence of string:chef.reply.empty is ever
// sent. Revision 15's build already does so (seam plan section R18.4), so these pin today's history: revision 18 must
// not change it. They replace the retired CHEF-C-098.3, which assumed preserve-thinking off.
import assert from 'node:assert/strict'
import { describe, it, type TestContext } from 'node:test'
import { chefCases, chefString } from './test-support/chef-vectors'
import { EngineKindDaemon } from './test-support/engine-kind-daemon'
import type { EngineReply } from './test-support/engine-kind-stub'

const NOTICE = chefString('chef.reply.empty')
const NOTICE_SENTENCES = NOTICE.split(/(?<=\.)\s+/).filter(Boolean)
const WINDOW = 40960
const reasoningOnly = (tokens: number): EngineReply => ({ steps: [{ reasoning: tokens }] })

interface HistoryReplyInput {
  content: string
  reasoning: string
  preserve_thinking: boolean
}

interface HistoryReplyExpect {
  sent_content: string
  visible_text: string
  holds_notice: boolean
}

/** chef_history_reply's judge: whether any sentence of the notice appears in `text`. */
function holdsNoticeSentence(text: string): boolean {
  return NOTICE_SENTENCES.some((sentence) => text.includes(sentence))
}

/** The content with every `<think>` block removed and trimmed, as chef_history_reply reads visible text. */
function visibleText(content: string): string {
  return content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
}

/** The assistant messages of the latest request the engine received. */
function assistantContents(daemon: EngineKindDaemon): unknown[] {
  const messages = daemon.engine.bodies().at(-1)?.messages as { role: string; content: unknown }[]
  return messages.filter((m) => m.role === 'assistant').map((m) => m.content)
}

/** Runs a turn whose round and extra pass give only reasoning in a chat with the given preserve-thinking setting,
 *  then the next turn, and returns the chat and the stored empty reply. */
async function emptyReplyThenNext(t: TestContext, preserveThinking: boolean | undefined): Promise<{ daemon: EngineKindDaemon; reasoning: string }> {
  const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: WINDOW })
  const conv = daemon.conversation(preserveThinking === undefined ? {} : { preserveThinking })
  daemon.engine.next(reasoningOnly(300), reasoningOnly(200))
  await daemon.send(conv, 'Why is the sky blue?')
  const empty = await daemon.lastReply(conv)
  assert.equal(daemon.engine.requests.length, 2, 'precondition: the round and the extra pass')
  assert.equal(empty.content, '', 'precondition: the reply with no answer is stored with empty content')
  assert.ok((empty.reasoning ?? '').trim().length > 0, 'precondition: the reply keeps its reasoning')
  daemon.engine.next({ steps: [{ text: 'Rayleigh scattering.' }] })
  await daemon.send(conv, 'Try again')
  return { daemon, reasoning: empty.reasoning ?? '' }
}

describe('flow:chef-empty-reply-notice, history (characterisation)', () => {
  it('CHEF-C-098.12 in a chat with preserve-thinking off, the next turn\'s engine request holds the reply with no answer as an assistant message whose content is "" and no sentence of string:chef.reply.empty (hr-001)', async (t) => {
    const { daemon } = await emptyReplyThenNext(t, false)

    assert.deepEqual(assistantContents(daemon), [''])
    assert.equal(holdsNoticeSentence(JSON.stringify(daemon.engine.bodies().at(-1))), false, 'no request body holds a sentence of the notice')
  })

  it("CHEF-C-098.13 in a chat with preserve-thinking on (a new chat's default), the next turn's engine request holds that reply as today's history sends a past reply, its reasoning folded in, with empty visible text and no sentence of string:chef.reply.empty (hr-002)", async (t) => {
    const { daemon, reasoning } = await emptyReplyThenNext(t, undefined)

    const contents = assistantContents(daemon)
    assert.deepEqual(contents, [`<think>\n${reasoning}\n</think>\n\n`])
    assert.equal(visibleText(String(contents[0])), '')
    assert.equal(holdsNoticeSentence(JSON.stringify(daemon.engine.bodies().at(-1))), false, 'no request body holds a sentence of the notice')
  })
})

describe('vector chef_history_reply (characterisation)', () => {
  for (const c of chefCases<HistoryReplyInput, HistoryReplyExpect>('chef_history_reply')) {
    const criterion = c.input.preserve_thinking ? 'CHEF-C-098.13' : 'CHEF-C-098.12'
    it(`${criterion} vector:chef_history_reply/${c.id} ${c.note}`, async (t) => {
      const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: WINDOW })
      const conv = daemon.conversation({ preserveThinking: c.input.preserve_thinking })
      daemon.store.addMessage(conv, 'user', 'Why is the sky blue?')
      daemon.store.addMessage(conv, 'assistant', c.input.content, { reasoning: c.input.reasoning })
      daemon.engine.next({ steps: [{ text: 'Rayleigh scattering.' }] })

      await daemon.send(conv, 'Try again')

      const [sent] = assistantContents(daemon)
      assert.equal(sent, c.expect.sent_content)
      assert.equal(visibleText(String(sent)), c.expect.visible_text)
      assert.equal(holdsNoticeSentence(String(sent)), c.expect.holds_notice)
    })
  }
})
