// flow:mgch-not-run-calls and flow:mgch-turn-end-awaiting-approval, web halves (MGCH-C-090.1, .3, .4, MGCH-C-091.2,
// .3, .5): a generate call that never ran shows its row with the not-run text for its reason and no done mark, live
// from the turn stream and from the stored reply a reload reads, after the text written before it. The wire shapes
// are the seam plan's (section 3, "Turn stream and stored shapes"): the `tool_call` frame `{ status: 'not_run',
// notRun, result }`, the stored record's `notRun`, the timeline's `{ type: 'tool', id }` block and the conversation
// read's `{ type: 'tool_call', callId, tool, prompt, status }` part. Runs the real app at the chat over the chat daemon.
import { closeChatApp, openChatApp } from '../../test/mgch-chat-app'
import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { messageWire } from '../../test/mgch-chat-daemon'
import { attachFrames, CHAT_ID, chatShows, installCardRoutes, pageAttached, REPLY_ID, runningChat, shownText, USER_ID } from '../../test/mgch-card-scene'
import { chatText } from '../../test/mgch-spec'

vi.setConfig({ testTimeout: 30_000 })

afterEach(() => {
  closeChatApp()
})

type NotRunReason = 'expired' | 'declined' | 'stopped'

const FOX = 'a red fox'
const WAVES = 'waves at dusk'
const NO_ANSWER = 'No answer within 1 minute; the call was not run.'
const DENIED = 'Denied by user.'

type ReplyBlock = { text: string } | { call: { id: string; tool: string; prompt: string; notRun: NotRunReason; result?: string } }

/** A stored reply holding `blocks` in order, as the conversation read answers it once the turn ended. */
function storedReply(blocks: ReplyBlock[]) {
  const calls = blocks.flatMap((block) => ('call' in block ? [block.call] : []))
  return messageWire(CHAT_ID, REPLY_ID, 2, 'assistant', blocks.map((block) => ('text' in block ? block.text : '')).join(''), {
    toolCalls: calls.map((call) => ({ id: call.id, name: call.tool, args: { prompt: call.prompt }, notRun: call.notRun, ...(call.result ? { result: call.result } : {}) })),
    timeline: blocks.map((block) => ('text' in block ? { type: 'text', text: block.text } : { type: 'tool', id: block.call.id })),
    parts: blocks.map((block) =>
      'text' in block ? { type: 'text', text: block.text } : { type: 'tool_call', callId: block.call.id, tool: block.call.tool, prompt: block.call.prompt, status: block.call.notRun },
    ),
    stats: { aborted: false },
  })
}

async function openStoredReply(userText: string, blocks: ReplyBlock[]): Promise<void> {
  await openChatApp(`/chat/${CHAT_ID}`, {}, (d) => {
    installCardRoutes(d)
    d.addConversation(CHAT_ID, [messageWire(CHAT_ID, USER_ID, 1, 'user', userText), storedReply(blocks)])
  })
  await chatShows(userText)
}

function lastReply(): HTMLElement {
  const replies = screen.queryAllByTestId('chat.message.assistant')
  const reply = replies.at(-1)
  if (!reply) throw new Error('no chat.message.assistant shown')
  return reply
}

/** The reply's one tool row, asserted to read `key` and to show no done mark. */
async function assertNotRunRow(key: string): Promise<HTMLElement> {
  const row = await waitFor(
    () => {
      const rows = within(lastReply()).queryAllByTestId('chat.tool_call')
      expect(rows, 'the tool rows of the reply').toHaveLength(1)
      return rows[0]
    },
    { timeout: 3_000 },
  )
  expect(shownText(within(row).queryByTestId('chat.tool_call.status')), 'the row status').toBe(chatText(key))
  expect(within(lastReply()).queryAllByTestId('chat.tool_call.done_mark'), 'done marks in the reply').toEqual([])
  return row
}

/** Whether `first` comes before `second` in the document. */
function comesBefore(first: Node, second: Node): boolean {
  return (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
}

function textNodeHolding(text: string): Node {
  const walker = document.createTreeWalker(lastReply(), NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if ((node.textContent ?? '').includes(text)) return node
  throw new Error(`the reply shows no text "${text}"`)
}

describe('a generate call that never ran, live', () => {
  it('MGCH-C-090.1 vector:mgch_unrun_call/uc-001 a generate_image call whose approval wait ran out shows the expired row and no done mark', async () => {
    let turn!: ReturnType<typeof runningChat>
    const { daemon } = await openChatApp(`/chat/${CHAT_ID}`, {}, (d) => {
      installCardRoutes(d)
      turn = runningChat(d, 'fox please')
    })
    await chatShows('fox please')
    await pageAttached(daemon)

    await turn.push(
      ...attachFrames(),
      { seq: 1, event: 'tool_call', data: { id: 'call-1', name: 'generate_image', args: { prompt: FOX }, status: 'awaiting_approval' } },
      { seq: 2, event: 'tool_call', data: { id: 'call-1', name: 'generate_image', args: { prompt: FOX }, status: 'not_run', notRun: 'expired', result: NO_ANSWER } },
    )

    const row = await assertNotRunRow('mgch.tool.not_run_expired')
    expect(shownText(row), 'the row names the prompt').toContain(FOX)
  })

  it('MGCH-C-090.4 vector:mgch_unrun_call/uc-002 a declined generate_video call shows the declined row and no done mark', async () => {
    let turn!: ReturnType<typeof runningChat>
    const { daemon } = await openChatApp(`/chat/${CHAT_ID}`, {}, (d) => {
      installCardRoutes(d)
      turn = runningChat(d, 'a video instead')
    })
    await chatShows('a video instead')
    await pageAttached(daemon)

    await turn.push(
      ...attachFrames(),
      { seq: 1, event: 'tool_call', data: { id: 'call-1', name: 'generate_video', args: { prompt: WAVES }, status: 'awaiting_approval' } },
      { seq: 2, event: 'tool_call', data: { id: 'call-1', name: 'generate_video', args: { prompt: WAVES }, status: 'not_run', notRun: 'declined', result: DENIED } },
    )

    await assertNotRunRow('mgch.tool.not_run_declined')
  })
})

describe('a generate call that never ran, after a reload', () => {
  it('MGCH-C-090.3 vector:mgch_unrun_call/uc-001 the reloaded chat shows the expired row after the text before it, with no done mark', async () => {
    await openStoredReply('fox please', [{ text: 'Sure.' }, { call: { id: 'call-1', tool: 'generate_image', prompt: FOX, notRun: 'expired', result: NO_ANSWER } }, { text: 'I could not make it.' }])

    const row = await assertNotRunRow('mgch.tool.not_run_expired')
    expect(comesBefore(textNodeHolding('Sure.'), row), 'the text written before the call comes before its row').toBe(true)
    expect(comesBefore(row, textNodeHolding('I could not make it.')), 'the text written after the call comes after its row').toBe(true)
  })

  it('MGCH-C-090.3 vector:mgch_unrun_call/uc-009 the reloaded chat shows a declined generate_image call as declined with no done mark', async () => {
    await openStoredReply('fox please', [{ call: { id: 'call-1', tool: 'generate_image', prompt: FOX, notRun: 'declined', result: DENIED } }])

    await assertNotRunRow('mgch.tool.not_run_declined')
  })

  it('MGCH-C-091.2 MGCH-C-091.5 vector:mgch_unrun_call/uc-006 after a Stop, the reloaded chat shows the text then the stopped row, and the message is not empty', async () => {
    await openStoredReply('fox', [{ text: 'Let me draw that.' }, { call: { id: 'call-1', tool: 'generate_image', prompt: FOX, notRun: 'stopped' } }])

    const row = await assertNotRunRow('mgch.tool.not_run_stopped')
    expect(shownText(row), 'the row names the prompt').toContain(FOX)
    expect(comesBefore(textNodeHolding('Let me draw that.'), row), 'the text before the call comes before its row').toBe(true)
  })

  it('MGCH-C-091.3 vector:mgch_unrun_call/uc-004 a reply whose only content is an expired call shows that call as expired', async () => {
    await openStoredReply('fox', [{ call: { id: 'call-1', tool: 'generate_image', prompt: FOX, notRun: 'expired', result: NO_ANSWER } }])

    const row = await assertNotRunRow('mgch.tool.not_run_expired')
    expect(shownText(row), 'the row names the prompt').toContain(FOX)
  })

  it('MGCH-C-091.4 vector:mgch_unrun_call/uc-005 after a daemon restart the chat shows the generate_video call with its prompt, stopped', async () => {
    await openStoredReply('waves', [{ call: { id: 'call-1', tool: 'generate_video', prompt: WAVES, notRun: 'stopped' } }])

    const row = await assertNotRunRow('mgch.tool.not_run_stopped')
    expect(shownText(row), 'the row names the prompt').toContain(WAVES)
  })
})
