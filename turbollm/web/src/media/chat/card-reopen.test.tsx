// A card catches up with its job from the parent's status read, never waiting for the next event (checks.md
// flow:mgch-card-reopen, flow:mgch-web-tab-catch-up, flow:mgch-web-remote-browser): after a page reload, after the
// chat was closed while the job ended, after the tab's connection dropped and returned; and a remote browser follows
// the same card through the daemon only. Runs the real app at the chat over the chat daemon (plan section 2,
// useJobCard: a status read on mount and on every event stream (re)open, a read every `value:mgch.card.poll_s` while
// the stream is down).
import { type ChatApp, closeChatApp, openChatApp } from '../../test/mgch-chat-app'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { focusTarget } from '../../test/mgen-a11y'
import { placePageMarker, renderApp } from '../../test/mgen-app'
import { COMFYUI_ADDRESS } from '../../test/mgen-fake-daemon'
import { jobSnapshot, messageWire } from '../../test/mgch-chat-daemon'
import {
  type CardRoutes,
  CHAT_ID,
  cards,
  chatOfForcedReplies,
  chatShows,
  endedJob,
  FOX,
  findCard,
  forcedChat,
  foreignDestinations,
  generationPart,
  inCard,
  installCardRoutes,
  JOB_ID,
  mediaRecord,
  renderingJob,
  stageOf,
} from '../../test/mgch-card-scene'
import { chatText, MGCH_VALUES } from '../../test/mgch-spec'

vi.setConfig({ testTimeout: 30_000 })

afterEach(() => {
  vi.useRealTimers()
  closeChatApp()
  vi.restoreAllMocks()
})

const CHAT_PATH = `/chat/${CHAT_ID}`
const CANCEL_PATH = new RegExp(`^/api/v1/media-generation/jobs/${JOB_ID}/cancel$`)
const JOB_STATUS_PATH = new RegExp(`^/api/v1/media-generation/jobs/${JOB_ID}$`)

/** Opens the chat holding the reply to `/image a red fox` whose stored part last read `lastState`, its job's status
 *  read answering `status`. */
async function openForcedReply(status: Record<string, unknown>, lastState = 'rendering'): Promise<ChatApp & { routes: CardRoutes }> {
  let routes!: CardRoutes
  const opened = await openChatApp(CHAT_PATH, {}, (d) => {
    routes = installCardRoutes(d)
    forcedChat(d, [generationPart({ lastState })])
    d.addConversation('c2', [messageWire('c2', 'u9', 1, 'user', 'something else'), messageWire('c2', 'a9', 2, 'assistant', 'sure')])
    d.jobs.set(JOB_ID, status)
    d.media_items.set('m-1', mediaRecord('m-1'))
  })
  await chatShows(`/image ${FOX}`)
  return Object.assign(opened, { routes })
}

/** Reloads the page: the app goes away with its caches and streams, and loads again at `path`. */
async function reloadPage(chat: ChatApp, path: string): Promise<void> {
  chat.app.unmount()
  chat.app = await renderApp(path)
}

describe('a card after the chat was left', () => {
  it('MGCH-C-036.1 after a page reload mid-render the card shows the current stage and step from the status read within 1 s, with no new event', async () => {
    const chat = await openForcedReply(renderingJob(JOB_ID, 8, 40, 20))
    await findCard()
    await chat.daemon.publishJob(renderingJob(JOB_ID, 10, 40, 25))

    // The job moves on while the page reloads; the event stream sends nothing about it afterwards.
    chat.daemon.jobs.set(JOB_ID, renderingJob(JOB_ID, 12, 40, 30))
    await reloadPage(chat, CHAT_PATH)
    await chatShows(`/image ${FOX}`)
    const card = await findCard()

    await waitFor(() => expect(stageOf(card)).toBe(chatText('mgen.stage.rendering', { step: 12, total: 40 })), { timeout: 1_000 })
    expect(chat.daemon.requestsTo('GET', JOB_STATUS_PATH).length, 'status reads of the job').toBeGreaterThan(0)
  })

  it('MGCH-C-036.2 a job that ended while another chat was open shows its result as soon as the chat is reopened', async () => {
    const chat = await openForcedReply(renderingJob(JOB_ID, 8, 40, 20))
    await findCard()

    await chat.app.navigateTo('/chat/c2')
    await chatShows('something else')
    await chat.daemon.publishJob(endedJob(JOB_ID, 'done', { mediaIds: ['m-1'] }))
    await chat.app.navigateTo(CHAT_PATH)
    await chatShows(`/image ${FOX}`)

    await waitFor(() => expect(screen.queryByTestId('mgch.result.image'), 'the result').not.toBeNull(), { timeout: 1_000 })
  })
})

describe('a browser tab whose connection drops', () => {
  it('MGCH-W-001.1 a tab whose connection drops mid-render and returns after the job finished shows the result in the card without a page reload', async () => {
    const chat = await openForcedReply(renderingJob(JOB_ID, 5, 20, 25))
    const card = await findCard()
    await waitFor(() => expect(stageOf(card)).toBe(chatText('mgen.stage.rendering', { step: 5, total: 20 })), { timeout: 2_000 })
    const marker = placePageMarker()

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    await act(async () => {
      chat.routes.cutConnection()
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      // The job ends while the page cannot hear it: only the status read knows (the stored part still says rendering).
      chat.daemon.jobs.set(JOB_ID, endedJob(JOB_ID, 'done', { mediaIds: ['m-1'] }))
      await vi.advanceTimersByTimeAsync(MGCH_VALUES.cardPollS * 1_000)
    })
    expect(inCard(card, 'mgch.result.image'), 'while the connection is down').toBeNull()
    await act(async () => {
      chat.routes.restoreConnection()
      // sse.ts reopens a dropped stream after SSE_RETRY_MS (3 s); the card polls every value:mgch.card.poll_s meanwhile.
      await vi.advanceTimersByTimeAsync(3_000)
      await vi.advanceTimersByTimeAsync(50)
    })
    vi.useRealTimers()

    await waitFor(() => expect(screen.queryByTestId('mgch.result.image'), 'the result after the connection returned').not.toBeNull(), { timeout: 3_000 })
    expect(marker.isConnected, 'the page was not reloaded').toBe(true)
  })
})

describe('a remote or LAN browser', () => {
  it('MGCH-W-003.1 a remote browser shows rendering steps and a live preview on a card, its Cancel ends the job cancelled, and it never addresses ComfyUI or another origin', async () => {
    const { daemon } = await openChatApp(CHAT_PATH, { credential: 'remote_with_media', browser: 'remote' }, (d) => {
      installCardRoutes(d, { credential: 'remote_with_media' })
      forcedChat(d, [generationPart({ lastState: 'rendering' })])
      d.jobs.set(JOB_ID, renderingJob(JOB_ID, 3, 30, 10))
    })
    await chatShows(`/image ${FOX}`)
    const card = await findCard()

    await daemon.publishJob(renderingJob(JOB_ID, 5, 30, 16.7))
    await daemon.emit('mgen.preview', { job: JOB_ID, seq: 1, mime: 'image/png', data: btoa('preview frame 1') })
    await waitFor(() => expect(stageOf(card)).toBe(chatText('mgen.stage.rendering', { step: 5, total: 30 })), { timeout: 2_000 })
    await waitFor(() => expect(inCard(card, 'mgch.card.preview'), 'the live preview').not.toBeNull(), { timeout: 2_000 })

    fireEvent.click(focusTarget(inCard(card, 'mgch.card.cancel') as HTMLElement))
    await waitFor(() => expect(daemon.requestsTo('POST', CANCEL_PATH)).toHaveLength(1), { timeout: 2_000 })
    await daemon.publishJob(endedJob(JOB_ID, 'cancelled'))

    await waitFor(() => expect(stageOf(card)).toBe(chatText('mgen.state.cancelled')), { timeout: 2_000 })
    expect(foreignDestinations(daemon, COMFYUI_ADDRESS)).toEqual([])
  })

  it('MGCH-W-003.2 (SF-24) a remote browser without media:generate sees the not-allowed marker in place of a result, and no Cancel, Retry, Use as input or panel', async () => {
    await openChatApp(CHAT_PATH, { credential: 'remote_without_media', browser: 'remote' }, (d) => {
      installCardRoutes(d, { credential: 'remote_without_media' })
      chatOfForcedReplies(d, [
        generationPart({ partId: 'p-done', jobId: 'j-done', lastState: 'done', mediaItems: [{ id: 'm-1', type: 'image', width: 1024, height: 768 }] }),
        generationPart({ partId: 'p-run', jobId: JOB_ID, lastState: 'rendering' }),
      ])
      d.jobs.set('j-done', endedJob('j-done', 'done', { mediaIds: ['m-1'] }))
      d.jobs.set(JOB_ID, jobSnapshot(JOB_ID))
      d.media_items.set('m-1', mediaRecord('m-1', { jobId: 'j-done' }))
    })
    await chatShows(`/image ${FOX}`)

    const marker = await screen.findAllByText(chatText('mgen.error.permission_denied', { capability: 'media:generate' }), undefined, { timeout: 3_000 })
    expect(marker.length, 'the not-allowed marker').toBeGreaterThan(0)
    expect(screen.queryAllByTestId('mgch.result.image'), 'no result image').toEqual([])
    for (const hidden of ['mgch.card.cancel', 'mgch.card.retry', 'mgch.result.use_as_input', 'mgch.panel.open']) {
      expect(screen.queryAllByTestId(hidden), hidden).toEqual([])
    }
    expect(cards().every((card) => inCard(card, 'mgch.card.cancel') === null)).toBe(true)
  })
})
