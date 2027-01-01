// What a reply shows for the model's generate tool calls (checks.md flow:mgch-tool-approval, flow:mgch-tool-job-lifecycle,
// contract:mgch-tool-refusals, flow:mgch-stop-tool-generation, web halves): the approval bar's generate text with the
// whole prompt, the card at the call's place in the reply while its job is queued, a refused call shown failed with
// the parent's reason, and Stop leaving the card cancelled. The page attaches to the reply the daemon runs
// (`GET .../stream`) and follows the turn frames of plan section 5 (`tool_call`, `part_added`, `part_done`).
import { closeChatApp, openChatApp } from '../../test/mgch-chat-app'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { focusTarget } from '../../test/mgen-a11y'
import { jobSnapshot, messageWire } from '../../test/mgch-chat-daemon'
import {
  attachFrames,
  CHAT_ID,
  chatShows,
  endedJob,
  findCard,
  inCard,
  installCardRoutes,
  JOB_ID,
  pageAttached,
  PART_ID,
  REPLY_ID,
  renderingJob,
  runningChat,
  stageOf,
  USER_ID,
} from '../../test/mgch-card-scene'
import { chatText } from '../../test/mgch-spec'

vi.setConfig({ testTimeout: 30_000 })

afterEach(() => {
  closeChatApp()
})

const HARBOUR = 'a slow pan across a misty harbour at dawn with fishing boats'

describe('the approval bar for a generate call', () => {
  it('MGCH-C-002.1 a generate_video call with an input image shows the approval bar with the animate text and the whole prompt', async () => {
    let turn!: ReturnType<typeof runningChat>
    const { daemon } = await openChatApp(`/chat/${CHAT_ID}`, {}, (d) => {
      installCardRoutes(d)
      turn = runningChat(d, 'animate it')
    })
    await chatShows('animate it')
    await pageAttached(daemon)

    await turn.push(...attachFrames(), {
      seq: 1,
      event: 'tool_call',
      data: { id: 'call-1', name: 'generate_video', args: { prompt: HARBOUR, input_image: 'attachment:a1' }, status: 'awaiting_approval' },
    })

    const bar = await screen.findByTestId('chat.tool_approval.bar', undefined, { timeout: 3_000 })
    expect(bar.textContent ?? '').toContain(chatText('mgch.tool.approval_animate', { prompt: HARBOUR }))
    for (const button of ['chat.tool_approval.allow_once', 'chat.tool_approval.allow_chat', 'chat.tool_approval.always_allow', 'chat.tool_approval.deny']) {
      expect(within(bar).queryByTestId(button), button).not.toBeNull()
    }
  })
})

describe('the card of a tool call', () => {
  it('MGCH-C-003.2 the reply shows the card after "Here:" at the call place while the job is still queued', async () => {
    let turn!: ReturnType<typeof runningChat>
    const { daemon } = await openChatApp(`/chat/${CHAT_ID}`, {}, (d) => {
      installCardRoutes(d)
      turn = runningChat(d, 'draw a fox')
      d.jobs.set(JOB_ID, jobSnapshot(JOB_ID, { jobs_ahead: 1 }))
    })
    await chatShows('draw a fox')
    await pageAttached(daemon)

    await turn.push(
      ...attachFrames(),
      { seq: 1, event: 'delta', data: { delta: 'Here:' } },
      { seq: 2, event: 'tool_call', data: { id: 'call-1', name: 'generate_image', args: { prompt: 'fox' }, status: 'pending' } },
      { seq: 3, event: 'part_added', data: { partId: PART_ID, jobId: JOB_ID, origin: 'tool', state: 'queued' } },
    )

    const card = await findCard()
    const reply = card.closest('[data-testid="chat.message.assistant"]')
    expect(reply, 'the card inside the assistant message').not.toBeNull()
    const here = within(reply as HTMLElement).getByText(/Here:/)
    expect(here.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING, 'the card after "Here:"').toBeTruthy()
    expect(stageOf(card)).toBe(chatText('mgen.stage.queued', { ahead: 1 }))
  })

  it('MGCH-C-005.2 a call refused with queue_full shows the tool call as failed with the queue_full text', async () => {
    const reason = chatText('mgen.error.queue_full')
    await openChatApp(`/chat/${CHAT_ID}`, {}, (d) => {
      installCardRoutes(d)
      d.addConversation(CHAT_ID, [
        messageWire(CHAT_ID, USER_ID, 1, 'user', 'draw a fox'),
        messageWire(CHAT_ID, REPLY_ID, 2, 'assistant', '', {
          toolCalls: [{ id: 'call-1', name: 'generate_image', args: { prompt: 'fox' }, result: JSON.stringify({ status: 'refused', category: 'queue_full', reason }), error: reason }],
          timeline: [{ type: 'tool', id: 'call-1' }],
        }),
      ])
    })
    await chatShows('draw a fox')

    const failed = await screen.findByTestId('chat.tool_call.failed', undefined, { timeout: 3_000 })
    expect(failed.textContent ?? '').toContain(reason)
  })

  it('MGCH-C-007.1 Stop during a tool generation cancels its job and the card shows cancelled', async () => {
    let turn!: ReturnType<typeof runningChat>
    const { daemon } = await openChatApp(`/chat/${CHAT_ID}`, {}, (d) => {
      installCardRoutes(d)
      turn = runningChat(d, 'fox')
      d.jobs.set(JOB_ID, renderingJob(JOB_ID, 5, 60, 8.3))
    })
    await chatShows('fox')
    await pageAttached(daemon)
    await turn.push(
      ...attachFrames(),
      { seq: 1, event: 'tool_call', data: { id: 'call-1', name: 'generate_image', args: { prompt: 'fox' }, status: 'pending' } },
      { seq: 2, event: 'part_added', data: { partId: PART_ID, jobId: JOB_ID, origin: 'tool', state: 'rendering' } },
    )
    const card = await findCard()

    fireEvent.click(focusTarget(await screen.findByTestId('chat.composer.stop', undefined, { timeout: 2_000 })))
    await waitFor(() => expect(daemon.requestsTo('POST', /^\/api\/v1\/chat\/stop$/)).toHaveLength(1), { timeout: 2_000 })
    // The daemon cancels the reply's job (MGCH-C-102) and stores the part as cancelled.
    const stored = daemon.conversations.get(CHAT_ID)
    if (stored) {
      stored.runningReplyId = null
      stored.messages = stored.messages.map((message) =>
        message.id === REPLY_ID
          ? { ...message, stats: { aborted: true, totalMs: 40 }, generationParts: [{ partId: PART_ID, origin: 'tool', toolCallId: 'call-1', kind: 'owning', jobId: JOB_ID, lastState: 'cancelled', requested: { mode: 'text_to_image', prompt: 'fox' }, mediaItems: [] }], timeline: [{ type: 'generation', id: PART_ID }] }
          : message,
      )
    }
    await daemon.publishJob(endedJob(JOB_ID, 'cancelled'))

    await waitFor(() => expect(stageOf((screen.queryAllByTestId('mgch.card')[0] ?? card) as HTMLElement)).toBe(chatText('mgen.state.cancelled')), { timeout: 3_000 })
    expect(inCard(screen.getAllByTestId('mgch.card')[0], 'mgch.card.cancel')).toBeNull()
  })
})
