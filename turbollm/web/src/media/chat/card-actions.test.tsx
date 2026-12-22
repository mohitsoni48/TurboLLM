// Cancel, Retry and the ended states of the progress card (checks.md flow:mgch-card-cancel, flow:mgch-card-retry,
// flow:mgch-card-failures, flow:mgch-fork-unfinished, a11y:mgch-keyboard-and-labels): Cancel sends one cancel per press
// and the card shows the end the parent reports; Retry posts the part's Retry and the same card follows the new job;
// a fork's copy follows its job read-only. Runs the real app at the chat over the chat daemon (plan section 2,
// GenerationCard and useJobCard; section 5, card Cancel and Retry).
import { closeChatApp, openChatApp } from '../../test/mgch-chat-app'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { focusTarget, tabUntilFocused } from '../../test/mgen-a11y'
import { type ChatDaemon, jobSnapshot } from '../../test/mgch-chat-daemon'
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
  generationPart,
  inCard,
  installCardRoutes,
  JOB_ID,
  mediaRecord,
  PART_ID,
  REPLY_ID,
  renderingJob,
  retryStartsNewJob,
  stageOf,
} from '../../test/mgch-card-scene'
import { chatText } from '../../test/mgch-spec'

vi.setConfig({ testTimeout: 30_000 })

afterEach(() => {
  closeChatApp()
})

const CANCEL_PATH = new RegExp(`^/api/v1/media-generation/jobs/${JOB_ID}/cancel$`)
const RETRY_PATH = /^\/api\/v1\/conversations\/[^/]+\/messages\/[^/]+\/parts\/[^/]+\/retry$/
const PNG_FRAME = btoa('preview frame 1')
const CUDA_FAILURE = chatText('mgen.error.backend_failed', { detail: 'CUDA out of memory' })

interface OpenedCard {
  daemon: ChatDaemon
  routes: CardRoutes
}

/** Opens the chat holding the reply to `/image a red fox`, whose job's status read answers `status`. */
async function openForcedReply(status: Record<string, unknown>): Promise<OpenedCard> {
  let routes!: CardRoutes
  const { daemon } = await openChatApp(`/chat/${CHAT_ID}`, {}, (d) => {
    routes = installCardRoutes(d)
    forcedChat(d, [generationPart({ jobId: String(status.id) })])
    d.jobs.set(String(status.id), status)
  })
  await chatShows(`/image ${FOX}`)
  return { daemon, routes }
}

function cancelButton(card: HTMLElement): HTMLElement {
  const button = inCard(card, 'mgch.card.cancel')
  if (!button) throw new Error('the card shows no Cancel')
  return focusTarget(button)
}

describe('Cancel on the card', () => {
  it('MGCH-C-033.1 Cancel on a queued job ends it cancelled, the card shows cancelled and Cancel is gone', async () => {
    const { daemon } = await openForcedReply(jobSnapshot(JOB_ID, { jobs_ahead: 1 }))
    const card = await findCard()

    fireEvent.click(cancelButton(card))
    await waitFor(() => expect(daemon.requestsTo('POST', CANCEL_PATH)).toHaveLength(1), { timeout: 2_000 })
    await daemon.publishJob(endedJob(JOB_ID, 'cancelled'))

    await waitFor(() => expect(stageOf(card)).toBe(chatText('mgen.state.cancelled')), { timeout: 2_000 })
    expect(inCard(card, 'mgch.card.cancel')).toBeNull()
  })

  it('MGCH-C-033.2 Cancel on a rendering job ends it cancelled and the card keeps no preview or partial result', async () => {
    const { daemon } = await openForcedReply(renderingJob(JOB_ID, 10, 60, 16.6))
    const card = await findCard()
    await daemon.emit('mgen.preview', { job: JOB_ID, seq: 1, mime: 'image/png', data: PNG_FRAME })
    await waitFor(() => expect(inCard(card, 'mgch.card.preview')).not.toBeNull(), { timeout: 2_000 })

    fireEvent.click(cancelButton(card))
    await waitFor(() => expect(daemon.requestsTo('POST', CANCEL_PATH)).toHaveLength(1), { timeout: 2_000 })
    await daemon.publishJob(endedJob(JOB_ID, 'cancelled'))

    await waitFor(() => expect(stageOf(card)).toBe(chatText('mgen.state.cancelled')), { timeout: 2_000 })
    expect(screen.queryAllByTestId('mgch.card.preview')).toEqual([])
    expect(screen.queryAllByTestId('mgch.result.image')).toEqual([])
  })

  it('MGCH-C-033.3 Cancel pressed twice sends one cancel while the first is unanswered, and the card shows cancelled once', async () => {
    const { daemon, routes } = await openForcedReply(renderingJob(JOB_ID, 10, 60, 16.6))
    const answerCancel = routes.holdNextCancel()
    const card = await findCard()
    const cancel = cancelButton(card)

    fireEvent.click(cancel)
    const shownAgain = inCard(card, 'mgch.card.cancel')
    fireEvent.click(shownAgain ? focusTarget(shownAgain) : cancel)
    await waitFor(() => expect(daemon.requestsTo('POST', CANCEL_PATH).length).toBeGreaterThan(0), { timeout: 2_000 })
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(daemon.requestsTo('POST', CANCEL_PATH), 'cancel requests while the first is unanswered').toHaveLength(1)

    await answerCancel({ status: 200, body: { state: 'cancelled' } })
    await daemon.publishJob(endedJob(JOB_ID, 'cancelled'))

    await waitFor(() => expect(stageOf(card)).toBe(chatText('mgen.state.cancelled')), { timeout: 2_000 })
    expect(within(card).getAllByTestId('mgch.card.stage'), 'one end line').toHaveLength(1)
    expect(daemon.requestsTo('POST', CANCEL_PATH), 'cancel requests in all').toHaveLength(1)
  })

  it('MGCH-C-033.4 Cancel racing the job finishing leaves the card showing the result, not cancelled', async () => {
    const { daemon, routes } = await openForcedReply(renderingJob(JOB_ID, 59, 60, 98.3))
    daemon.media_items.set('m-1', mediaRecord('m-1'))
    const answerCancel = routes.holdNextCancel()
    const card = await findCard()

    fireEvent.click(cancelButton(card))
    await waitFor(() => expect(daemon.requestsTo('POST', CANCEL_PATH)).toHaveLength(1), { timeout: 2_000 })
    await daemon.publishJob(endedJob(JOB_ID, 'done', { mediaIds: ['m-1'] }))
    await answerCancel({ status: 200, body: { state: 'done' } })

    await waitFor(() => expect(screen.queryByTestId('mgch.result.image'), 'the result').not.toBeNull(), { timeout: 2_000 })
    expect(screen.queryAllByTestId('mgch.card').map(stageOf)).not.toContain(chatText('mgen.state.cancelled'))
  })
})

describe('Retry on the card', () => {
  /** A failed card whose Retry the daemon answers with job `job-retry`, which the conversation then names. */
  async function openFailedCard(): Promise<OpenedCard> {
    const opened = await openForcedReply(endedJob(JOB_ID, 'failed', { reason: CUDA_FAILURE }))
    retryStartsNewJob(opened.daemon, opened.routes)
    return opened
  }

  it('MGCH-C-034.1 Retry on a failed card posts the Retry of that part once', async () => {
    const { daemon } = await openFailedCard()
    const card = await findCard()
    const retry = inCard(card, 'mgch.card.retry')
    expect(retry, 'Retry on the failed card').not.toBeNull()

    fireEvent.click(focusTarget(retry as HTMLElement))

    await waitFor(() => expect(daemon.requestsTo('POST', RETRY_PATH)).toHaveLength(1), { timeout: 2_000 })
    expect(daemon.requestsTo('POST', RETRY_PATH)[0].path).toBe(`/api/v1/conversations/${CHAT_ID}/messages/${REPLY_ID}/parts/${PART_ID}/retry`)
  })

  it('MGCH-C-034.2 after Retry the same card shows the new job progress and the reply holds no extra part', async () => {
    const { daemon } = await openFailedCard()
    const card = await findCard()
    fireEvent.click(focusTarget(inCard(card, 'mgch.card.retry') as HTMLElement))
    await waitFor(() => expect(daemon.requestsTo('POST', RETRY_PATH)).toHaveLength(1), { timeout: 2_000 })

    await daemon.publishJob(renderingJob('job-retry', 3, 20, 15))

    await waitFor(() => expect(stageOf(cards()[0])).toBe(chatText('mgen.stage.rendering', { step: 3, total: 20 })), { timeout: 2_000 })
    expect(cards(), 'cards in the reply').toHaveLength(1)
    expect(inCard(cards()[0], 'mgch.card.retry')).toBeNull()
  })

  it('MGCH-C-034.4 Retry is not shown on a done or a rendering card, and is offered on a cancelled and an interrupted card', async () => {
    await openChatApp(`/chat/${CHAT_ID}`, {}, (d) => {
      installCardRoutes(d)
      chatOfForcedReplies(d, [
        generationPart({ partId: 'p-render', jobId: 'j-render', lastState: 'rendering' }),
        generationPart({ partId: 'p-cancel', jobId: 'j-cancel', lastState: 'cancelled' }),
        generationPart({ partId: 'p-int', jobId: 'j-int', lastState: 'interrupted' }),
        generationPart({ partId: 'p-done', jobId: 'j-done', lastState: 'done', mediaItems: [{ id: 'm-1', type: 'image', width: 1024, height: 768 }] }),
      ])
      d.jobs.set('j-render', renderingJob('j-render', 4, 20, 20))
      d.jobs.set('j-cancel', endedJob('j-cancel', 'cancelled'))
      d.jobs.set('j-int', endedJob('j-int', 'interrupted'))
      d.jobs.set('j-done', endedJob('j-done', 'done', { mediaIds: ['m-1'] }))
      d.media_items.set('m-1', mediaRecord('m-1', { jobId: 'j-done' }))
    })
    await chatShows(`/image ${FOX}`)
    await waitFor(() => expect(screen.queryByTestId('mgch.result.image'), 'the done result').not.toBeNull(), { timeout: 3_000 })

    const byStage = new Map(cards().map((card) => [stageOf(card), card]))
    const rendering = byStage.get(chatText('mgen.stage.rendering', { step: 4, total: 20 }))
    const cancelled = byStage.get(chatText('mgen.state.cancelled'))
    const interrupted = byStage.get(chatText('mgen.state.interrupted'))
    expect(rendering && inCard(rendering, 'mgch.card.retry'), 'Retry on the rendering card').toBeNull()
    expect(cancelled && inCard(cancelled, 'mgch.card.retry'), 'Retry on the cancelled card').not.toBeNull()
    expect(interrupted && inCard(interrupted, 'mgch.card.retry'), 'Retry on the interrupted card').not.toBeNull()
    expect(screen.queryAllByTestId('mgch.card.retry'), 'Retry buttons on the page: the cancelled and the interrupted card only').toHaveLength(2)
  })
})

describe('an ended job without media says why', () => {
  it('MGCH-C-035.1 a job failed with backend_failed shows failed with ComfyUI message in the reason', async () => {
    const { daemon } = await openForcedReply(renderingJob(JOB_ID, 3, 20, 15))
    const card = await findCard()

    await daemon.publishJob(endedJob(JOB_ID, 'failed', { category: 'backend_failed', reason: CUDA_FAILURE }))

    await waitFor(() => expect(stageOf(card)).toBe(chatText('mgen.state.failed', { reason: CUDA_FAILURE })), { timeout: 2_000 })
    expect(stageOf(card)).toContain('CUDA out of memory')
  })

  it('MGCH-C-035.2 a job interrupted by a restart shows interrupted and Retry', async () => {
    await openForcedReply(endedJob(JOB_ID, 'interrupted'))
    const card = await findCard()

    expect(stageOf(card)).toBe(chatText('mgen.state.interrupted'))
    expect(inCard(card, 'mgch.card.retry')).not.toBeNull()
  })
})

describe("a fork's copy of an unfinished card", () => {
  it('MGCH-C-082.5 Fork from here on the reply to /image a red fox while its job renders opens a fork whose copied card shows the current stage, then the image', async () => {
    const { daemon, app } = await openChatApp(`/chat/${CHAT_ID}`, {}, (d) => {
      installCardRoutes(d)
      forcedChat(d, [generationPart({ lastState: 'rendering' })])
      d.jobs.set(JOB_ID, renderingJob(JOB_ID, 7, 20, 35))
      d.media_items.set('m-1', mediaRecord('m-1'))
    })
    await chatShows(`/image ${FOX}`)
    await findCard()
    const fork = screen.queryAllByTestId('chat.message.fork')
    expect(fork.length, 'Fork from here on the messages').toBeGreaterThan(0)

    fireEvent.click(focusTarget(fork[fork.length - 1]))

    await waitFor(() => expect(app.location()).toMatch(/fork-/), { timeout: 3_000 })
    await waitFor(() => expect(stageOf(cards()[0])).toBe(chatText('mgen.stage.rendering', { step: 7, total: 20 })), { timeout: 2_000 })
    await daemon.publishJob(endedJob(JOB_ID, 'done', { mediaIds: ['m-1'] }))
    await waitFor(() => expect(screen.queryByTestId('mgch.result.image'), "the image in the fork's copy").not.toBeNull(), { timeout: 2_000 })
  })

  it("MGCH-C-082.7 a fork's copied card shows no Cancel while its job runs and no Retry after it fails, while the source card offers both", async () => {
    const { daemon, app } = await openChatApp('/chat/fork-1', {}, (d) => {
      installCardRoutes(d)
      forcedChat(d, [generationPart({ lastState: 'rendering' })])
      forcedChat(d, [generationPart({ kind: 'reference', lastState: 'rendering', source: { conversation: CHAT_ID, message: REPLY_ID, partId: PART_ID } })], { convId: 'fork-1' })
      d.jobs.set(JOB_ID, renderingJob(JOB_ID, 7, 20, 35))
    })
    await chatShows(`/image ${FOX}`)

    const copied = await findCard()
    expect(stageOf(copied)).toBe(chatText('mgen.stage.rendering', { step: 7, total: 20 }))
    expect(inCard(copied, 'mgch.card.cancel'), "Cancel on the fork's copy").toBeNull()

    await app.navigateTo(`/chat/${CHAT_ID}`)
    await chatShows(`/image ${FOX}`)
    await waitFor(() => expect(inCard(cards()[0], 'mgch.card.cancel'), 'Cancel on the source card').not.toBeNull(), { timeout: 3_000 })
    await daemon.publishJob(endedJob(JOB_ID, 'failed', { reason: CUDA_FAILURE }))
    await waitFor(() => expect(inCard(cards()[0], 'mgch.card.retry'), 'Retry on the source card').not.toBeNull(), { timeout: 2_000 })

    await app.navigateTo('/chat/fork-1')
    await chatShows(`/image ${FOX}`)
    await waitFor(() => expect(stageOf(cards()[0])).toBe(chatText('mgen.state.failed', { reason: CUDA_FAILURE })), { timeout: 3_000 })
    expect(inCard(cards()[0], 'mgch.card.retry'), "Retry on the fork's copy").toBeNull()
  })
})

describe('the card and result controls by keyboard', () => {
  it('MGCH-C-071.1 Cancel, Retry, Details and Use as input are reached by Tab, work with Enter or Space and are named from their string keys', async () => {
    const { daemon } = await openChatApp(`/chat/${CHAT_ID}`, {}, (d) => {
      installCardRoutes(d)
      chatOfForcedReplies(d, [
        generationPart({ partId: 'p-run', jobId: JOB_ID, lastState: 'rendering' }),
        generationPart({ partId: 'p-fail', jobId: 'j-fail', lastState: 'failed' }),
        generationPart({ partId: 'p-done', jobId: 'j-done', lastState: 'done', mediaItems: [{ id: 'm-1', type: 'image', width: 1024, height: 768 }] }),
      ])
      d.jobs.set(JOB_ID, renderingJob(JOB_ID, 4, 20, 20))
      d.jobs.set('j-fail', endedJob('j-fail', 'failed', { reason: CUDA_FAILURE }))
      d.jobs.set('j-done', endedJob('j-done', 'done', { mediaIds: ['m-1'] }))
      d.media_items.set('m-1', mediaRecord('m-1', { jobId: 'j-done' }))
      d.details.set('p-done', { job: { id: 'j-done', mode: 'text_to_image', requested: { prompt: FOX }, resolved: { seed: 7, steps: 20, width: 1024, height: 768 }, workflow: { name: 'sdxl-basic', version: '1' }, ignored_fields: [] }, media: [mediaRecord('m-1', { jobId: 'j-done' })] })
    })
    await chatShows(`/image ${FOX}`)
    const user = userEvent.setup()

    const cancel = focusTarget(await screen.findByTestId('mgch.card.cancel', undefined, { timeout: 3_000 }))
    expect(cancel).toHaveAccessibleName(new RegExp(chatText('mgch.card.cancel')))
    await tabUntilFocused(user, cancel)
    await user.keyboard('{Enter}')
    await waitFor(() => expect(daemon.requestsTo('POST', CANCEL_PATH), 'Cancel by Enter').toHaveLength(1), { timeout: 2_000 })

    const retry = focusTarget(screen.getByTestId('mgch.card.retry'))
    expect(retry).toHaveAccessibleName(new RegExp(chatText('mgch.card.retry')))
    await tabUntilFocused(user, retry)
    await user.keyboard(' ')
    await waitFor(() => expect(daemon.requestsTo('POST', RETRY_PATH), 'Retry by Space').toHaveLength(1), { timeout: 2_000 })

    const details = focusTarget(screen.getByTestId('mgch.result.details'))
    expect(details).toHaveAccessibleName(new RegExp(chatText('mgch.result.details')))
    await tabUntilFocused(user, details)
    await user.keyboard('{Enter}')
    expect(await screen.findByTestId('mgch.result.details_panel', undefined, { timeout: 2_000 })).toBeVisible()

    const useAsInput = focusTarget(screen.getByTestId('mgch.result.use_as_input'))
    expect(useAsInput).toHaveAccessibleName(new RegExp(chatText('mgch.result.use_as_input')))
    await tabUntilFocused(user, useAsInput)
    await user.keyboard('{Enter}')
    expect(await screen.findByTestId('mgch.panel', undefined, { timeout: 2_000 })).toBeVisible()
  })
})
