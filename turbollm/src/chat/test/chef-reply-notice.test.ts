// flow:chef-empty-reply-notice, flow:chef-empty-reply-after-tool, flow:chef-empty-reply-other-endings and vector
// chef_reply_notice (CHEF-C-098, CHEF-C-115), daemon half: a turn that ends on its own whose reply, after the extra pass,
// has no visible text and no generation part is stored with the no-answer marker and the turn stream's end says the
// same; its content stays empty and is sent to the model as it is; one log line names the chat and the reply. A
// stopped, failed, waiting or still streaming reply, one with text and one with a generation part get no marker.
// Owner's fix-now decision SB-1 (CHEF-R15-SB-1), tested under CHEF-C-098: an HTTP refusal of the extra pass is an engine
// failure, not a reply that ended without an answer. The marker is `stats.noAnswer` (seam plan section 0.5,
// CHEF-R15-SF-5). The page half is web/src/screens/chef-reply-notice.test.tsx.
import assert from 'node:assert/strict'
import { describe, it, type TestContext } from 'node:test'
import { ChatMediaRig } from '../media/test/test-support/chat-media-rig'
import { GENERATE_IMAGE } from '../media/test/test-support/tool-flow'
import { chefCases, chefString } from './test-support/chef-vectors'
import { EngineKindDaemon, type FinishedTurn, type RunningTurn, type StoredMessage } from './test-support/engine-kind-daemon'
import type { EngineReply } from './test-support/engine-kind-stub'

/** The no-answer marker's field in the reply's stats (CHEF-R15-SF-5). */
const NO_ANSWER = 'noAnswer'
const NOTICE = chefString('chef.reply.empty')
const WINDOW = 40960
const reasoningOnly = (tokens: number): EngineReply => ({ steps: [{ reasoning: tokens }] })

/** A history message's text without the reasoning the history builder folds in as `<think>` blocks, which a new chat
 *  does by default (preserveThinking) and CHEF-C-115 leaves unchanged. */
function visibleText(content: unknown): string {
  return typeof content === 'string' ? content.replace(/<think>[\s\S]*?<\/think>\s*/g, '') : JSON.stringify(content)
}

function isMarked(stats: Record<string, unknown> | undefined): boolean {
  return stats?.[NO_ANSWER] === true
}

/** Every console.log line from now on, for the daemon log (CHEF-C-115). */
function logLines(t: TestContext): string[] {
  const lines: string[] = []
  t.mock.method(console, 'log', (...args: unknown[]) => {
    lines.push(args.map(String).join(' '))
  })
  return lines
}

async function boot(t: TestContext, options: { autoAllow?: boolean } = {}): Promise<{ daemon: EngineKindDaemon; conv: string }> {
  const daemon = await EngineKindDaemon.boot(t, { kind: 'mlx', contextWindow: WINDOW, autoAllow: options.autoAllow })
  return { daemon, conv: daemon.conversation() }
}

/** A turn whose round and extra pass give only reasoning. */
async function emptyTurn(daemon: EngineKindDaemon, conv: string, content = 'Why is the sky blue?'): Promise<FinishedTurn> {
  daemon.engine.next(reasoningOnly(300), reasoningOnly(200))
  const turn = await daemon.send(conv, content)
  assert.equal(daemon.engine.requests.length, 2, 'precondition: the round and the extra pass')
  assert.equal(daemon.engine.bodies()[1].tool_choice, 'none', 'precondition: the second request is the extra pass')
  return turn
}

/** Starts a send whose engine holds, and resolves once the engine has `requests` requests in total, with the turn's
 *  end still to come. */
async function heldSend(daemon: EngineKindDaemon, conv: string, requests: number): Promise<RunningTurn> {
  const turn = await daemon.startSend(conv, 'hold on')
  await daemon.engine.waitForRequests(requests)
  return turn
}

/** The stored reply once the turn asks for approval of its web_search call. */
async function replyAwaitingApproval(daemon: EngineKindDaemon, conv: string, turn: RunningTurn): Promise<StoredMessage> {
  await turn.waitFor((f) => f.event === 'tool_call' && f.data.status === 'awaiting_approval', 'approval request')
  return daemon.lastReply(conv)
}

describe('flow:chef-empty-reply-notice (daemon half)', () => {
  it('CHEF-C-098.1 a turn whose round and extra pass give only reasoning is stored with the no-answer marker and empty content, and the turn stream ends saying so', async (t) => {
    const { daemon, conv } = await boot(t)

    const turn = await emptyTurn(daemon, conv)

    const reply = await daemon.lastReply(conv)
    assert.equal(isMarked(reply.stats), true, `the stored reply carries stats.${NO_ANSWER}: ${JSON.stringify(reply.stats)}`)
    assert.equal(reply.content, '')
    assert.ok((reply.reasoning ?? '').length > 0, 'precondition: the reply keeps its reasoning')
    assert.equal(isMarked(turn.doneMessage?.stats as Record<string, unknown>), true, "the done frame's message carries the marker")
  })

  it('CHEF-C-098.2 reading the chat again gives the same marked reply', async (t) => {
    const { daemon, conv } = await boot(t)
    await emptyTurn(daemon, conv)

    const first = await daemon.lastReply(conv)
    const again = await daemon.lastReply(conv)

    assert.equal(isMarked(again.stats), true)
    assert.deepEqual(again, first)
  })

  it('CHEF-C-098.3 the next turn\'s engine request holds that reply with empty text and no part of string:chef.reply.empty', async (t) => {
    const { daemon, conv } = await boot(t)
    await emptyTurn(daemon, conv)
    const marked = await daemon.lastReply(conv)
    assert.equal(isMarked(marked.stats), true, 'precondition: the empty reply is marked')
    daemon.engine.next({ steps: [{ text: 'Rayleigh scattering.' }] })

    await daemon.send(conv, 'Try again')

    const next = daemon.engine.bodies()[2]
    const messages = next.messages as { role: string; content: unknown }[]
    const empty = messages.filter((m) => m.role === 'assistant')
    assert.deepEqual(empty.map((m) => visibleText(m.content)), [''], 'the empty reply is sent as an assistant message whose visible text is ""')
    const raw = JSON.stringify(next)
    for (const sentence of NOTICE.split(/(?<=\.) /)) assert.equal(raw.includes(sentence), false, `the request holds no "${sentence}"`)
  })

  it('CHEF-C-115 the daemon log keeps the extra pass line and adds one line naming the chat and the reply only', async (t) => {
    const { daemon, conv } = await boot(t)
    const lines = logLines(t)

    await emptyTurn(daemon, conv, 'Why is the sky blue?')

    const reply = await daemon.lastReply(conv)
    assert.ok(lines.some((line) => line.includes('making extra pass')), 'the extra pass line, as on the base')
    const named = lines.filter((line) => line.includes(conv) && line.includes(reply.id))
    assert.equal(named.length, 1, `one line names the chat and the reply: ${JSON.stringify(lines)}`)
    assert.match(named[0], /no answer/i)
    assert.equal(named[0].includes('sky'), false, 'the line holds nothing of the chat')
  })
})

describe('flow:chef-empty-reply-after-tool (daemon half)', () => {
  it('CHEF-C-098.4 a web_search turn whose final round and extra pass give no visible text is marked and keeps its tool call', async (t) => {
    const { daemon, conv } = await boot(t)
    daemon.engine.next({ steps: [{ call: 'web_search', args: { query: 'fox' } }] }, reasoningOnly(100), reasoningOnly(80))

    await daemon.send(conv, 'search foxes')

    const reply = await daemon.lastReply(conv)
    assert.equal((reply.toolCalls ?? []).length, 1, 'precondition: the reply holds the web_search call')
    assert.equal(isMarked(reply.stats), true)
  })
})

describe('flow:chef-empty-reply-other-endings (daemon half)', () => {
  it('CHEF-C-098.5 a turn whose extra pass gives text stores that text and no marker', async (t) => {
    const { daemon, conv } = await boot(t)
    daemon.engine.next(reasoningOnly(100), { steps: [{ text: 'The answer.' }] })

    await daemon.send(conv, 'a')

    const reply = await daemon.lastReply(conv)
    assert.equal(reply.content, 'The answer.')
    assert.equal(isMarked(reply.stats), false)
  })

  it('CHEF-C-098.6 a reply stopped before any visible text is not marked, also when read again', async (t) => {
    const { daemon, conv } = await boot(t)
    daemon.engine.next({ steps: [{ reasoning: 100 }, { hold: true }] })
    const { finished } = await heldSend(daemon, conv, 1)

    await daemon.stop(conv)
    await finished

    const reply = await daemon.lastReply(conv)
    assert.equal(reply.stats.aborted, true, 'precondition: the reply was stopped')
    assert.equal(isMarked(reply.stats), false)
    assert.equal(isMarked((await daemon.lastReply(conv)).stats), false)
  })

  it('CHEF-C-098.7 a reply that ends with an engine error sends the error and is not marked', async (t) => {
    const { daemon, conv } = await boot(t)
    daemon.engine.next({ steps: [{ reasoning: 50 }, { engineError: 'out of memory' }] })

    const turn = await daemon.send(conv, 'c')

    assert.equal(turn.errors[0]?.data.code, 'engine_error')
    assert.match(String(turn.errors[0]?.data.message), /out of memory/)
    assert.equal(isMarked((await daemon.lastReply(conv)).stats), false)
  })

  it('CHEF-C-098 SB-1 an extra pass refused with HTTP 503 ends the turn as an engine failure with its reason, not as a reply with no answer', async (t) => {
    const { daemon, conv } = await boot(t)
    daemon.engine.next(reasoningOnly(100), { steps: [], refuse: { status: 503, body: { error: { message: 'Loading model' } } } })

    const turn = await daemon.send(conv, 'e')

    assert.equal(daemon.engine.requests[1]?.body.tool_choice, 'none', 'precondition: the refused request is the extra pass')
    assert.equal(turn.errors.length, 1, `the turn sends one error frame (the base sends none): ${JSON.stringify(turn.frames.map((f) => f.event))}`)
    assert.equal(turn.errors[0].data.code, 'engine_error')
    assert.match(String(turn.errors[0].data.message), /503/)
    assert.match(String(turn.errors[0].data.message), /Loading model/)
    assert.equal(isMarked((await daemon.lastReply(conv)).stats), false, 'the reply is not marked as ending with no answer')
  })

  it('CHEF-C-098.9 while the extra pass streams, the stored reply carries no marker; once it ends with no text, it does', async (t) => {
    const { daemon, conv } = await boot(t)
    daemon.engine.next(reasoningOnly(100), { steps: [{ reasoning: 60 }, { hold: true }] })
    const { finished } = await heldSend(daemon, conv, 2)

    const during = (await daemon.messages(conv)).filter((m) => m.role === 'assistant').at(-1)
    daemon.engine.release()
    await finished

    assert.equal(isMarked(during?.stats), false, 'no marker while the turn runs')
    assert.equal(isMarked((await daemon.lastReply(conv)).stats), true, 'the marker once the turn ended on its own')
  })

  it('CHEF-C-098.9 a reply waiting for a tool approval carries no marker (rn-008)', async (t) => {
    const { daemon, conv } = await boot(t, { autoAllow: false })
    daemon.engine.next({ steps: [{ call: 'web_search', args: { query: 'fox' } }] })
    const turn = await heldSend(daemon, conv, 1)

    const waiting = await replyAwaitingApproval(daemon, conv, turn)
    await daemon.stop(conv)
    await turn.finished

    assert.equal(isMarked(waiting.stats), false)
  })
})

describe('flow:chef-empty-reply-other-endings, generation part (daemon half)', () => {
  it('CHEF-C-098.8 a reply holding a generation part and no text is not marked (rn-006)', async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-098.8', autoAllow: true })
    const conv = await rig.conversation()
    rig.script.next({ call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: 'call_fox' })
    rig.script.next({ text: '<think>done</think>' })
    rig.script.next({ text: '<think>still nothing</think>' })

    await rig.send(conv, { content: 'd' }).finished()

    const reply = (await rig.messages(conv, 'assistant')).at(-1)
    assert.ok((reply?.generationParts ?? []).length > 0, 'precondition: the reply holds a generation part')
    assert.equal(reply?.content.trim().replace(/<think>[\s\S]*?<\/think>/g, ''), '', 'precondition: no visible text')
    assert.equal(isMarked(reply?.stats), false)
  })
})

interface NoticeInput {
  ending: 'on_own' | 'stopped' | 'failed' | 'waiting' | 'streaming'
  content: string
  has_generation_part: boolean
}

interface NoticeExpect {
  marked: boolean
  shown_text: string | null
  stored_content: string
}

/** The stored reply of a turn ending as the case says, with `content` streamed as the reply's text. */
async function replyEnding(t: TestContext, input: NoticeInput): Promise<StoredMessage | undefined> {
  if (input.has_generation_part) {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-098', autoAllow: true })
    const conv = await rig.conversation()
    rig.script.next({ call: GENERATE_IMAGE, args: { prompt: 'fox' }, id: 'call_fox' })
    rig.script.next({ text: '<think>a</think>' })
    rig.script.next({ text: '<think>b</think>' })
    await rig.send(conv, { content: 'd' }).finished()
    return (await rig.messages(conv, 'assistant')).at(-1) as StoredMessage | undefined
  }
  const { daemon, conv } = await boot(t, { autoAllow: input.ending !== 'waiting' })
  const text = input.content === '' ? [] : [{ text: input.content }]
  if (input.ending === 'on_own') {
    daemon.engine.next({ steps: [{ reasoning: 3 }, ...text] }, { steps: [{ reasoning: 3 }, ...text] })
    await daemon.send(conv, 'q')
    return daemon.lastReply(conv)
  }
  if (input.ending === 'failed') {
    daemon.engine.next({ steps: [{ reasoning: 3 }, ...text, { engineError: 'out of memory' }] })
    await daemon.send(conv, 'q')
    return daemon.lastReply(conv)
  }
  if (input.ending === 'waiting') {
    daemon.engine.next({ steps: [{ call: 'web_search', args: { query: 'fox' } }] })
    const turn = await heldSend(daemon, conv, 1)
    const waiting = await replyAwaitingApproval(daemon, conv, turn)
    await daemon.stop(conv)
    await turn.finished
    return waiting
  }
  daemon.engine.next({ steps: [{ reasoning: 3 }, ...text, { hold: true }] })
  const { finished } = await heldSend(daemon, conv, 1)
  if (input.ending === 'streaming') {
    const during = (await daemon.messages(conv)).filter((m) => m.role === 'assistant').at(-1)
    daemon.engine.release()
    await finished
    return during
  }
  await daemon.stop(conv)
  await finished
  return daemon.lastReply(conv)
}

describe('vector chef_reply_notice (daemon half)', () => {
  for (const c of chefCases<NoticeInput, NoticeExpect>('chef_reply_notice')) {
    it(`${c.expect.marked ? 'CHEF-C-115' : 'CHEF-C-098'} vector:chef_reply_notice/${c.id} ${c.note}`, async (t) => {
      const reply = await replyEnding(t, c.input)

      assert.ok(reply, 'precondition: the chat holds the reply')
      assert.equal(isMarked(reply.stats), c.expect.marked, `stats.${NO_ANSWER} ${c.expect.marked ? 'set' : 'absent'}: ${JSON.stringify(reply.stats)}`)
      assert.equal(reply.content.includes(NOTICE), false, 'the stored content never holds the notice')
      const visible = reply.content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
      if (c.expect.marked) assert.equal(visible, '', 'a marked reply stores no visible text')
      else if (c.expect.shown_text !== null) assert.equal(visible, c.expect.shown_text, 'the stored text is the shown text')
    })
  }
})
