// A reply that waits while the chat model is swapped out for media generation (checks.md flow:mgch-waiting-message,
// flow:mgch-wait-polling, flow:mgch-wait-failure-ahead, flow:mgch-wait-reload-failure, flow:mgch-tool-reply-wait and
// flow:mgch-web-tab-catch-up, web halves): the jobs left, then the reloading text naming the model, a failure ahead
// as a notice, a reload failure as the reply's error, a read of the model wait state every `value:mgch.wait.poll_s`
// until the reply starts, and the current count as soon as a hidden tab shows again. The page attaches to the reply
// the daemon holds (`GET .../stream`, the `waiting` turn frame of plan section 5) and follows the parent's events and
// model wait read (plan section 2, WaitingNotice).
import { closeChatApp, openChatApp } from '../../test/mgch-chat-app'
import { act, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type ChatDaemon, type LiveTurn, type MessageWire, jobSnapshot, messageWire } from '../../test/mgch-chat-daemon'
import {
  attachFrames,
  type CardRoutes,
  CHAT_ID,
  type ModelWait,
  MODEL_NAME,
  endedJob,
  FOX,
  findCard,
  generationPart,
  inCard,
  installCardRoutes,
  JOB_ID,
  mediaRecord,
  PART_ID,
  reloading,
  replyWire,
  runningChat,
  shownText,
  stageOf,
  waitingFor,
  chatShows,
  pageAttached,
} from '../../test/mgch-card-scene'
import { chatPattern, chatText, MGCH_VALUES } from '../../test/mgch-spec'

vi.setConfig({ testTimeout: 30_000 })

afterEach(() => {
  vi.useRealTimers()
  closeChatApp()
  vi.restoreAllMocks()
})

const POLL_MS = MGCH_VALUES.waitPollS * 1_000
const OUT_OF_MEMORY = chatText('mgen.error.backend_failed', { detail: 'out of memory' })

interface WaitingReply {
  daemon: ChatDaemon
  routes: CardRoutes
  turn: LiveTurn
}

/** Opens chat c1 whose reply to "hello" (after `earlier`) the daemon holds while the chat model is swapped out for
 *  `jobsLeft` jobs; the model wait read answers the same. */
async function openHeldReply(jobsLeft: number, earlier: MessageWire[] = []): Promise<WaitingReply> {
  let routes!: CardRoutes
  let turn!: LiveTurn
  const { daemon } = await openChatApp(`/chat/${CHAT_ID}`, { model: null, scene: { phase: 'running', hold_reason: 'queue', queued: jobsLeft, model: MODEL_NAME } }, (d) => {
    routes = installCardRoutes(d)
    routes.modelWait = waitingFor(jobsLeft)
    turn = runningChat(d, 'hello', earlier)
  })
  await chatShows('hello')
  await pageAttached(daemon)
  return { daemon, routes, turn }
}

/** The parent's model wait state changes: the read answers `wait`, and the event stream says so. */
async function modelWaitBecomes(reply: WaitingReply, wait: ModelWait, queue: { phase: 'running' | 'reloading'; queued: number }): Promise<void> {
  reply.routes.modelWait = wait
  await reply.daemon.emit('mgen.model_wait', wait)
  await reply.daemon.emit('mgen.queue', { phase: queue.phase, hold_reason: 'queue', queued: queue.queued, running: null, model: MODEL_NAME })
}

async function findWaitText(timeout = 3_000): Promise<HTMLElement> {
  return screen.findByTestId('mgch.wait.text', undefined, { timeout })
}

function waitText(): string {
  return shownText(screen.queryByTestId('mgch.wait.text'))
}

describe('a message sent while the chat model is swapped out', () => {
  it('MGCH-C-050.1 the reply shows waiting for media with 3, then 2 after one job ends', async () => {
    const reply = await openHeldReply(3)
    await reply.turn.push(...attachFrames(), { seq: 1, event: 'waiting', data: { count: 3 } })

    const text = await findWaitText()
    expect(text.closest('[data-testid="chat.message.assistant"]'), 'inside the reply').not.toBeNull()
    expect(shownText(text)).toBe(chatText('mgen.chat.waiting_for_media', { count: 3 }))

    await reply.daemon.publishJob(endedJob('one', 'done', { mediaIds: ['m-one'] }))
    await modelWaitBecomes(reply, waitingFor(2), { phase: 'running', queued: 2 })

    await waitFor(() => expect(waitText()).toBe(chatText('mgen.chat.waiting_for_media', { count: 2 })), { timeout: 3_000 })
  })

  it('MGCH-C-050.3 once the model is loaded the waiting reply streams "hello back" without the user sending again', async () => {
    const reply = await openHeldReply(1)
    await reply.turn.push(...attachFrames(), { seq: 1, event: 'waiting', data: { count: 1 } })
    await findWaitText()

    reply.daemon.setModel({ key: MODEL_NAME, name: 'Qwen3 8B', ctx: 8192 })
    await modelWaitBecomes(reply, { held: false, reads: null, count: null, model: null }, { phase: 'running', queued: 0 })
    await reply.turn.push({ seq: 2, event: 'delta', data: { delta: 'hello back' } })

    await waitFor(() => expect(shownText(screen.queryByTestId('chat.reply.text'))).toContain('hello back'), { timeout: 3_000 })
    expect(reply.daemon.sends(), 'messages sent again').toEqual([])
    expect(screen.queryAllByTestId('mgch.wait.text'), 'the waiting text once the reply streams').toEqual([])
  })

  it('MGCH-C-050.4 after the last job ends and while the queue reloads, the reply shows the reloading text naming the model and no job count', async () => {
    const reply = await openHeldReply(1)
    await reply.turn.push(...attachFrames(), { seq: 1, event: 'waiting', data: { count: 1 } })
    await findWaitText()

    await reply.daemon.publishJob(endedJob('one', 'done', { mediaIds: ['m-one'] }))
    await modelWaitBecomes(reply, reloading(), { phase: 'reloading', queued: 0 })

    await waitFor(() => expect(waitText()).toBe(chatText('mgen.stage.reloading', { model: MODEL_NAME })), { timeout: 3_000 })
    expect(waitText()).not.toMatch(chatPattern('mgen.chat.waiting_for_media'))
  })
})

describe('a waiting message keeps reading the model wait state', () => {
  it('MGCH-C-051.1 with the event stream silent, the count drops within poll_s plus 1 s of a job ending, and the reads are poll_s apart', async () => {
    const reply = await openHeldReply(2)
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    await reply.turn.push(...attachFrames(), { seq: 1, event: 'waiting', data: { count: 2 } })
    await waitFor(() => expect(waitText()).toBe(chatText('mgen.chat.waiting_for_media', { count: 2 })), { timeout: 3_000 })

    // A job ends; no event reaches the page. Only the model wait read knows.
    const endedAt = Date.now()
    reply.routes.modelWait = waitingFor(1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS + 1_000)
    })
    expect(waitText(), `shown ${Date.now() - endedAt} ms after the job ended`).toBe(chatText('mgen.chat.waiting_for_media', { count: 1 }))

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4 * POLL_MS)
    })
    const reads = reply.routes.modelWaitReadsAt.filter((at) => at >= endedAt)
    expect(reads.length, 'reads while waiting').toBeGreaterThanOrEqual(4)
    const gaps = reads.slice(1).map((at, index) => at - reads[index])
    for (const gap of gaps) expect(Math.abs(gap - POLL_MS), `gaps between reads ${gaps.join(', ')} ms`).toBeLessThanOrEqual(150)
  })

  it('MGCH-C-051.2 the page stops reading the model wait state once the reply starts', async () => {
    const reply = await openHeldReply(1)
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    await reply.turn.push(...attachFrames(), { seq: 1, event: 'waiting', data: { count: 1 } })
    await waitFor(() => expect(waitText()).toBe(chatText('mgen.chat.waiting_for_media', { count: 1 })), { timeout: 3_000 })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * POLL_MS)
    })
    expect(reply.routes.modelWaitReadsAt.length, 'reads while waiting').toBeGreaterThan(0)

    reply.routes.modelWait = { held: false, reads: null, count: null, model: null }
    await reply.turn.push({ seq: 2, event: 'delta', data: { delta: 'hello back' } })
    const readsAtStart = reply.routes.modelWaitReadsAt.length
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })

    expect(reply.routes.modelWaitReadsAt.length - readsAtStart, 'reads after the reply started').toBe(0)
  })
})

describe('a failure while a message waits', () => {
  it('MGCH-C-052.1 a job failing while a message waits shows the failed-ahead notice with the reason, and the failed job card shows the failure', async () => {
    const earlier = [messageWire(CHAT_ID, 'u0', 1, 'user', `/image ${FOX}`), replyWire(CHAT_ID, 'a0', 2, [{ part: generationPart({ jobId: 'one', lastState: 'queued' }) }])]
    const reply = await openHeldReply(2, earlier)
    reply.daemon.jobs.set('one', jobSnapshot('one'))
    await reply.turn.push(...attachFrames(), { seq: 1, event: 'waiting', data: { count: 2 } })
    await findWaitText()

    await reply.daemon.publishJob(endedJob('one', 'failed', { category: 'backend_failed', reason: OUT_OF_MEMORY }))
    await modelWaitBecomes(reply, waitingFor(1), { phase: 'running', queued: 1 })

    const notice = await screen.findByTestId('mgch.wait.notice', undefined, { timeout: 3_000 })
    expect(notice.closest('[data-testid="chat.message.assistant"]'), 'inside the waiting reply').not.toBeNull()
    expect(shownText(notice)).toBe(chatText('mgch.wait.failed_ahead', { reason: OUT_OF_MEMORY }))
    expect(waitText(), 'still waiting').toBe(chatText('mgen.chat.waiting_for_media', { count: 1 }))
    expect(stageOf(await findCard()), "the failed job's own card").toBe(chatText('mgen.state.failed', { reason: OUT_OF_MEMORY }))
  })
})

describe('a reload that fails', () => {
  it('MGCH-C-053.1 a reload failure ends the waiting reply with the reload_failed text, and the done result stays in its chat', async () => {
    const earlier = [
      messageWire(CHAT_ID, 'u0', 1, 'user', `/image ${FOX}`),
      replyWire(CHAT_ID, 'a0', 2, [{ part: generationPart({ jobId: 'one', lastState: 'done', mediaItems: [{ id: 'm-one', type: 'image', width: 1024, height: 768 }] }) }]),
    ]
    const reply = await openHeldReply(1, earlier)
    reply.daemon.jobs.set('one', endedJob('one', 'done', { mediaIds: ['m-one'] }))
    reply.daemon.media_items.set('m-one', mediaRecord('m-one', { jobId: 'one' }))
    await reply.turn.push(...attachFrames(), { seq: 1, event: 'waiting', data: { count: 1 } })
    await findWaitText()
    const failure = chatText('mgen.error.reload_failed', { model: MODEL_NAME })

    // The daemon ends the turn with the parent's reason and keeps it on the reply (MGCH-C-106).
    const stored = reply.daemon.conversations.get(CHAT_ID)
    if (stored) {
      stored.runningReplyId = null
      stored.messages = stored.messages.map((message) => (message.id === 'a1' ? { ...message, stats: { aborted: true, totalMs: 10, error: failure } } : message))
    }
    await reply.turn.push({ seq: 2, event: 'error', data: { code: 'reload_failed', message: failure } })

    const error = await screen.findByTestId('chat.reply.error', undefined, { timeout: 3_000 })
    expect(error.closest('[data-testid="chat.message.assistant"]')).not.toBeNull()
    expect(shownText(error)).toContain(failure)
    expect(screen.queryAllByTestId('mgch.result.image'), 'the done result').toHaveLength(1)
  })
})

describe('a tool reply paused on its own job while the model is swapped out', () => {
  /** Opens chat c1 whose reply called generate_image; its job `JOB_ID` ended done while the model is still out. */
  async function openPausedToolReply(wait: ModelWait, waitingFrame: Record<string, unknown>): Promise<WaitingReply> {
    const reply = await openHeldReply(wait.count ?? 0)
    reply.routes.modelWait = wait
    reply.daemon.jobs.set(JOB_ID, endedJob(JOB_ID, 'done', { mediaIds: ['m-1'] }))
    reply.daemon.media_items.set('m-1', mediaRecord('m-1'))
    await reply.turn.push(
      ...attachFrames(),
      { seq: 1, event: 'tool_call', data: { id: 'call-1', name: 'generate_image', args: { prompt: 'fox' }, status: 'pending' } },
      { seq: 2, event: 'part_added', data: { partId: PART_ID, jobId: JOB_ID, origin: 'tool', state: 'queued' } },
      { seq: 3, event: 'part_done', data: { partId: PART_ID, jobId: JOB_ID, state: 'done', mediaItems: [{ id: 'm-1', type: 'image', width: 1024, height: 768 }] } },
      { seq: 4, event: 'waiting', data: waitingFrame },
    )
    return reply
  }

  /** Checks the reply shows the result, and under it `expected` as its waiting text. */
  async function expectResultThenWaiting(expected: string): Promise<void> {
    const result = await screen.findByTestId('mgch.result.image', undefined, { timeout: 3_000 })
    const text = await findWaitText()
    expect(shownText(text)).toBe(expected)
    expect(result.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING, 'the waiting text under the result').toBeTruthy()
  }

  async function expectReplyContinues(reply: WaitingReply): Promise<void> {
    reply.routes.modelWait = { held: false, reads: null, count: null, model: null }
    await reply.turn.push({ seq: 5, event: 'delta', data: { delta: 'after' } })
    await waitFor(() => expect(shownText(screen.queryByTestId('chat.reply.text'))).toContain('after'), { timeout: 3_000 })
    expect(screen.queryAllByTestId('mgch.wait.text')).toEqual([])
  }

  it('MGCH-C-056.1 a tool reply whose job ended with two jobs still queued shows its result, then waiting for media with 2, and continues after the reload', async () => {
    const reply = await openPausedToolReply(waitingFor(2), { count: 2 })

    await expectResultThenWaiting(chatText('mgen.chat.waiting_for_media', { count: 2 }))
    await expectReplyContinues(reply)
  })

  it('MGCH-C-056.2 a tool reply whose job was the last of the queue shows its result and under it the reloading text naming the model, then continues', async () => {
    const reply = await openPausedToolReply(reloading(), { reloading: true, model: MODEL_NAME })

    await expectResultThenWaiting(chatText('mgen.stage.reloading', { model: MODEL_NAME }))
    expect(inCard(await findCard(), 'mgch.result.image'), 'the result on its card').not.toBeNull()
    await expectReplyContinues(reply)
  })
})

describe('a hidden tab', () => {
  it('MGCH-W-001.2 a tab hidden while a message waits shows the current count within 1 s of showing again', async () => {
    const reply = await openHeldReply(3)
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    await reply.turn.push(...attachFrames(), { seq: 1, event: 'waiting', data: { count: 3 } })
    await waitFor(() => expect(waitText()).toBe(chatText('mgen.chat.waiting_for_media', { count: 3 })), { timeout: 3_000 })

    // Right after a read, so the next timed read is a whole value:mgch.wait.poll_s away.
    const readsBefore = reply.routes.modelWaitReadsAt.length
    for (let tick = 0; tick < 40 && reply.routes.modelWaitReadsAt.length === readsBefore; tick++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
    }
    expect(reply.routes.modelWaitReadsAt.length, 'a timed read of the model wait state').toBeGreaterThan(readsBefore)

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    // Two jobs end while the tab is hidden; the hidden tab's event stream is closed (live-events.ts).
    reply.routes.modelWait = waitingFor(1)
    visibility.mockReturnValue('visible')
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(900)
    })

    expect(waitText()).toBe(chatText('mgen.chat.waiting_for_media', { count: 1 }))
  })
})
