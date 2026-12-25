// flow:chef-empty-reply-notice, flow:chef-empty-reply-after-tool and flow:chef-empty-reply-other-endings, the page half
// (CHEF-C-098, CHEF-C-115), with the fixed CHEF-PLAN SB-4 (owner decision "Copy on empty reply"). The real app at a
// chat over the chat daemon: a reply the daemon marked as ending with no answer (`stats.noAnswer`, plan section 0.5)
// shows `string:chef.reply.empty` in its reply text (`chat.reply.text`), after the reasoning disclosure and any tool
// call and before the figures row, live and when the chat is opened again; every other ending shows no notice. The
// daemon half is src/chat/test/chef-reply-notice.test.ts. Revision 18 (flow:chef-empty-reply-notice-wording,
// CHEF-C-098.11, vector chef_notice_wording): the notice is the spec's one text, naming no setting and holding no
// drafting note, whatever limited the reply; revision 15's page shows the older wording.
import { closeChatApp, openChatApp } from '../test/mgch-chat-app'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MgenStringsProvider } from '../media/mgen-strings'
import { generationPart, replyWire } from '../test/mgch-card-scene'
import { LiveTurn, type MessageWire, messageWire } from '../test/mgch-chat-daemon'
import { pressSend, typeInComposer } from '../test/mgch-composer-driver'
import {
  CHAT,
  type ChefCase,
  chatWith,
  chefCases,
  contentActions,
  disclosureOf,
  figuresOf,
  findReply,
  installSpeech,
  markedReply,
  NOTICE,
  precedes,
  REASONING,
  REPLY,
  ROUND_FIGURES,
  removeSpeech,
  replyTexts,
  USER,
} from '../test/chef-reply-scene'

vi.setConfig({ testTimeout: 60_000 })

afterEach(() => {
  closeChatApp()
  removeSpeech()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const QUESTION = 'Tell me about foxes'
const SEARCH_CALL = { id: 'call-1', name: 'web_search', args: { query: 'fox' }, result: 'Result 1: foxes are small canids.' }

/** Opens the app at the chat holding `messages`. */
function openChat(messages: MessageWire[]) {
  return openChatApp(`/chat/${CHAT}`, {}, (daemon) => daemon.addConversation(CHAT, messages))
}

/** Whether the page shows the notice anywhere. */
function noticeShown(): boolean {
  return screen.queryAllByText((_, element) => element?.textContent?.trim() === NOTICE && element.children.length === 0).length > 0
}

/** Closes the app and opens it again at the same chat, as a reload does. */
async function reopen(messages: MessageWire[]): Promise<HTMLElement> {
  closeChatApp()
  await openChat(messages)
  return findReply()
}

describe('flow:chef-empty-reply-notice (page half)', () => {
  it('CHEF-C-098.1 a turn that ends with no answer shows string:chef.reply.empty in the reply text, after the reasoning disclosure and before the figures row', async () => {
    const { daemon } = await openChat([])
    const turn = new LiveTurn()
    daemon.answerNextSend(turn)
    const user = userEvent.setup()

    await typeInComposer(user, QUESTION)
    await pressSend(user)
    await waitFor(() => expect(daemon.sends()).toHaveLength(1))
    await turn.push(
      { seq: 0, event: 'meta', data: { userMessageId: USER, assistantMessageId: REPLY } },
      ...REASONING.split(' ').map((word, i) => ({ seq: i + 1, event: 'reasoning', data: { delta: `${word} ` } })),
    )
    daemon.addConversation(CHAT, chatWith(markedReply()))
    await turn.push({ seq: 100, event: 'done', data: { message: markedReply() } })

    const reply = await findReply()
    await waitFor(() => expect(replyTexts(reply), 'the reply text is the notice').toEqual([NOTICE]))
    const notice = within(reply).getByTestId('chat.reply.text')
    expect(precedes(disclosureOf(reply), notice), 'the notice comes after the reasoning disclosure').toBe(true)
    expect(precedes(notice, figuresOf(reply)), 'the notice comes before the figures row').toBe(true)
    expect(within(reply).queryByTestId('chat.reply.error'), 'no error card beside the notice').toBeNull()
  })

  it('CHEF-C-098.2 opening the chat again shows the same notice in the same place', async () => {
    await openChat(chatWith(markedReply()))
    await findReply()

    const reply = await reopen(chatWith(markedReply()))

    await waitFor(() => expect(replyTexts(reply)).toEqual([NOTICE]))
    const notice = within(reply).getByTestId('chat.reply.text')
    expect(precedes(disclosureOf(reply), notice)).toBe(true)
    expect(precedes(notice, figuresOf(reply))).toBe(true)
  })

  it('CHEF-C-098 SB-4 a reply showing the notice offers no Copy, Read aloud or Edit that would act on its empty content', async () => {
    installSpeech(vi.stubGlobal)
    const answered = messageWire(CHAT, 'a0', 2, 'assistant', 'Foxes are small canids.', { stats: { ...ROUND_FIGURES } })
    await openChat([messageWire(CHAT, 'u0', 1, 'user', 'What is a fox?'), answered, { ...messageWire(CHAT, USER, 3, 'user', QUESTION) }, { ...markedReply(), seq: 4 }])
    const [plain, marked] = await screen.findAllByTestId('chat.message.assistant', undefined, { timeout: 10_000 })
    const offered = contentActions(plain)
    expect([offered.copy, offered.speak, offered.edit].map(Boolean), 'precondition: a reply with text offers Copy, Read aloud and Edit').toEqual([true, true, true])

    const actions = contentActions(marked)

    expect({ copy: !!actions.copy, speak: !!actions.speak, edit: !!actions.edit }, 'the marked reply offers none of them').toEqual({ copy: false, speak: false, edit: false })
    await waitFor(() => expect(replyTexts(marked), 'and it shows the notice').toEqual([NOTICE]))
  })

  it('CHEF-C-098.10 the notice is in the accessibility tree as plain reply text, styled as a reply, and its text comes from the string key', async () => {
    const fromKey = 'Notice text from the string key'
    const answered = messageWire(CHAT, 'a0', 2, 'assistant', 'Foxes are small canids.', { stats: { ...ROUND_FIGURES } })
    await openChatApp(
      `/chat/${CHAT}`,
      {},
      (daemon) => daemon.addConversation(CHAT, [messageWire(CHAT, 'u0', 1, 'user', 'What is a fox?'), answered, messageWire(CHAT, USER, 3, 'user', QUESTION), { ...markedReply(), seq: 4 }]),
      (app) => <MgenStringsProvider catalogue={{ 'chef.reply.empty': fromKey }}>{app}</MgenStringsProvider>,
    )
    const [plain, marked] = await screen.findAllByTestId('chat.message.assistant', undefined, { timeout: 10_000 })

    await waitFor(() => expect(replyTexts(marked), 'the notice reads the string key').toEqual([fromKey]))
    const notice = within(marked).getByTestId('chat.reply.text')
    expect(notice.closest('[aria-hidden="true"]'), 'not hidden from assistive technology').toBeNull()
    expect(screen.getByText(fromKey), 'a reader finds it by its text').toBe(notice.querySelector('*') ?? notice)
    expect(notice.className, 'the same classes as a reply text').toBe(within(plain).getByTestId('chat.reply.text').className)
  })
})

interface WordingInput {
  text?: string
  string_key?: string
}

interface WordingExpect {
  acceptable: boolean
  findings: string[]
}

/** chef_notice_wording's rules, in its order: phrases a notice must not hold, matched ignoring letter case. */
const WORDING_RULES: readonly (readonly [finding: string, phrase: string])[] = [
  ['names_max_response_tokens', 'max response tokens'],
  ['names_settings', 'settings'],
  ['holds_drafting_note', '(assumption'],
]

/** The rules `text` breaks, as chef_notice_wording judges a notice. */
function wordingFindings(text: string): string[] {
  const folded = text.toLowerCase()
  return WORDING_RULES.filter(([, phrase]) => folded.includes(phrase)).map(([finding]) => finding)
}

/** Three replies that ended with no answer, limited by an explicit max tokens (600), by value:chef.reply.max_tokens and
 *  by the context window (rn-011 to rn-013): the daemon stores them alike, with the marker and the figures of a cut
 *  reasoning round. */
function repliesLimitedThreeWays(): MessageWire[] {
  const limited = (seq: number, id: string, genTokens: number) => ({ ...markedReply('', { stats: { ...ROUND_FIGURES, genTokens, noAnswer: true } }), id, seq })
  return [
    messageWire(CHAT, 'u1', 1, 'user', 'explicit'),
    limited(2, 'a1', 600),
    messageWire(CHAT, 'u2', 3, 'user', 'ceiling'),
    limited(4, 'a2', 8192),
    messageWire(CHAT, 'u3', 5, 'user', 'window'),
    limited(6, 'a3', 6288),
  ]
}

describe('flow:chef-empty-reply-notice-wording (page half)', () => {
  it('CHEF-C-098.11 replies limited by an explicit max tokens, by value:chef.reply.max_tokens and by the context window show one same notice, the spec\'s text, naming neither Max response tokens nor Settings and holding no drafting note (nw-001, rn-011 to rn-013)', async () => {
    await openChat(repliesLimitedThreeWays())
    const replies = await screen.findAllByTestId('chat.message.assistant', undefined, { timeout: 10_000 })
    expect(replies, 'precondition: the three replies').toHaveLength(3)

    await waitFor(() => expect(replies.flatMap(replyTexts)).toEqual([NOTICE, NOTICE, NOTICE]))
    const shown = within(replies[0]).getByTestId('chat.reply.text').textContent ?? ''
    expect(wordingFindings(shown), 'the shown text breaks none of chef_notice_wording\'s rules').toEqual([])
  })
})

describe('vector chef_notice_wording', () => {
  for (const vector of chefCases<WordingInput, WordingExpect>('chef_notice_wording')) {
    it(`CHEF-C-098.11 vector:chef_notice_wording/${vector.id} ${vector.note}`, async () => {
      const text = vector.input.string_key ? await shownNoticeText() : (vector.input.text ?? '')

      const findings = wordingFindings(text)

      expect({ acceptable: findings.length === 0, findings }).toEqual(vector.expect)
    })
  }
})

/** The notice as the page shows it for a marked reply, judged against the spec's string (nw-001). */
async function shownNoticeText(): Promise<string> {
  await openChat(chatWith(markedReply()))
  const reply = await findReply()
  await waitFor(() => expect(replyTexts(reply)).toHaveLength(1))
  const [shown] = replyTexts(reply)
  expect(shown, "the page shows the spec's string:chef.reply.empty").toBe(NOTICE)
  return shown
}

describe('flow:chef-empty-reply-after-tool (page half)', () => {
  it('CHEF-C-098.4 a marked reply after a web_search call shows the tool call, then the notice', async () => {
    const reply = markedReply('', { toolCalls: [SEARCH_CALL] })
    await openChat(chatWith(reply))
    const shown = await findReply()

    await waitFor(() => expect(replyTexts(shown)).toEqual([NOTICE]))
    const call = within(shown).getByTestId('chat.tool_call')
    expect(precedes(call, within(shown).getByTestId('chat.reply.text')), 'the tool call comes before the notice').toBe(true)
  })
})

describe('flow:chef-empty-reply-other-endings (page half)', () => {
  it('CHEF-C-098.5 a reply whose extra pass gave text shows that text and no notice', async () => {
    await openChat(chatWith(messageWire(CHAT, REPLY, 2, 'assistant', 'Foxes are small canids.', { reasoning: REASONING, stats: { ...ROUND_FIGURES } })))
    const reply = await findReply()

    await waitFor(() => expect(replyTexts(reply)).toEqual(['Foxes are small canids.']))
    expect(noticeShown()).toBe(false)
  })

  it('CHEF-C-098.6 a reply stopped before any visible text shows no notice, also when opened again', async () => {
    const stopped = messageWire(CHAT, REPLY, 2, 'assistant', '', { reasoning: REASONING, stats: { aborted: true, totalMs: 900 } })
    await openChat(chatWith(stopped))
    await findReply()
    expect(noticeShown()).toBe(false)

    await reopen(chatWith(stopped))

    expect(noticeShown()).toBe(false)
  })

  it('CHEF-C-098.7 a turn that ends with an engine error shows the error and no notice', async () => {
    const { daemon } = await openChat([])
    const turn = new LiveTurn()
    daemon.answerNextSend(turn)
    const user = userEvent.setup()
    await typeInComposer(user, QUESTION)
    await pressSend(user)
    await waitFor(() => expect(daemon.sends()).toHaveLength(1))

    await turn.push(
      { seq: 0, event: 'meta', data: { userMessageId: USER, assistantMessageId: REPLY } },
      { seq: 1, event: 'reasoning', data: { delta: 'Let me think. ' } },
      { seq: 2, event: 'error', data: { message: 'Engine error: the model server stopped' } },
    )
    daemon.addConversation(CHAT, chatWith(messageWire(CHAT, REPLY, 2, 'assistant', '', { reasoning: 'Let me think. ', stats: { aborted: false, totalMs: 900 } })))

    expect(await screen.findByText(/the model server stopped/, undefined, { timeout: 5_000 }), 'the engine error is shown').toBeTruthy()
    expect(noticeShown()).toBe(false)
  })

  it('CHEF-C-098.8 a reply holding a generation part and no text shows no notice', async () => {
    const part = generationPart()
    await openChat([messageWire(CHAT, USER, 1, 'user', '/image a red fox'), replyWire(CHAT, REPLY, 2, [{ part }], { stats: { ...ROUND_FIGURES } })])
    await screen.findByTestId('mgch.card', undefined, { timeout: 10_000 })

    expect(noticeShown()).toBe(false)
  })

  it('CHEF-C-098.9 a reply still streaming its reasoning, or waiting for a tool approval, shows no notice', async () => {
    const { daemon } = await openChat([])
    const turn = new LiveTurn()
    daemon.answerNextSend(turn)
    const user = userEvent.setup()
    await typeInComposer(user, QUESTION)
    await pressSend(user)
    await waitFor(() => expect(daemon.sends()).toHaveLength(1))

    await turn.push({ seq: 0, event: 'meta', data: { userMessageId: USER, assistantMessageId: REPLY } }, { seq: 1, event: 'reasoning', data: { delta: 'Let me think. ' } })
    expect(noticeShown(), 'streaming').toBe(false)
    await turn.push({ seq: 2, event: 'tool_call', data: { ...SEARCH_CALL, result: undefined, status: 'awaiting_approval' } })
    await screen.findByTestId('chat.tool_approval.bar', undefined, { timeout: 5_000 })

    expect(noticeShown(), 'waiting for approval').toBe(false)
  })
})

interface NoticeInput {
  ending: 'on_own' | 'stopped' | 'failed' | 'streaming' | 'waiting'
  content: string
  has_generation_part: boolean
}
interface NoticeExpect {
  marked: boolean
  shown_text: string | null
  stored_content: string
}

/** The stored reply of a finished vector case, as the daemon writes it for that ending. */
function storedReply(input: NoticeInput, expected: NoticeExpect): MessageWire {
  if (input.has_generation_part) return replyWire(CHAT, REPLY, 2, [{ part: generationPart() }], { stats: { ...ROUND_FIGURES } })
  const stats = input.ending === 'stopped' ? { aborted: true, totalMs: 900 } : { ...ROUND_FIGURES, ...(expected.marked ? { noAnswer: true } : {}) }
  return messageWire(CHAT, REPLY, 2, 'assistant', input.content, { reasoning: REASONING, stats })
}

describe('vector chef_reply_notice (page half)', () => {
  for (const vector of chefCases<NoticeInput, NoticeExpect>('chef_reply_notice')) {
    it(`CHEF-C-098 vector:chef_reply_notice/${vector.id} ${vector.note}`, async () => {
      await showCase(vector)
      const reply = await findReply()

      if (vector.expect.shown_text === null) {
        expect(replyTexts(reply), 'no reply text').toEqual([])
        expect(noticeShown(), 'no notice').toBe(false)
      } else {
        await waitFor(() => expect(replyTexts(reply)).toEqual([vector.expect.shown_text]))
      }
    })
  }
})

/** Puts the case's reply on the page: finished and stored, or still running (streaming, or waiting for approval). */
async function showCase(vector: ChefCase<NoticeInput, NoticeExpect>): Promise<void> {
  const { ending } = vector.input
  if (ending !== 'streaming' && ending !== 'waiting') {
    await openChat(chatWith(storedReply(vector.input, vector.expect)))
    return
  }
  const { daemon } = await openChat([])
  const turn = new LiveTurn()
  daemon.answerNextSend(turn)
  const user = userEvent.setup()
  await typeInComposer(user, QUESTION)
  await pressSend(user)
  await waitFor(() => expect(daemon.sends()).toHaveLength(1))
  await turn.push({ seq: 0, event: 'meta', data: { userMessageId: USER, assistantMessageId: REPLY } }, { seq: 1, event: 'reasoning', data: { delta: 'Let me think. ' } })
  if (ending === 'waiting') {
    await turn.push({ seq: 2, event: 'tool_call', data: { ...SEARCH_CALL, result: undefined, status: 'awaiting_approval' } })
    await screen.findByTestId('chat.tool_approval.bar', undefined, { timeout: 5_000 })
  }
}
