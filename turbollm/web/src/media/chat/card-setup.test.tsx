// The setup card in a reply where the result would be (checks.md flow:mgch-setup-card, web half): a part refused
// `not_configured` shows the parent's setup text with Open Settings and Retry; Open Settings goes to Settings at the
// ComfyUI section; Retry posts the part's Retry and the part becomes a progress card; a job failed
// `backend_unreachable` shows the setup card, while one failed `backend_failed` shows a failed card. Runs the real app
// at the chat over the chat daemon (plan section 2, SetupCard; section 3, SettingsScreen focus parameter).
import { closeChatApp, openChatApp } from '../../test/mgch-chat-app'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { focusTarget } from '../../test/mgen-a11y'
import type { RenderedApp } from '../../test/mgen-app'
import { type ChatDaemon, jobSnapshot } from '../../test/mgch-chat-daemon'
import {
  CHAT_ID,
  cards,
  chatOfForcedReplies,
  chatShows,
  endedJob,
  FOX,
  findCard,
  forcedChat,
  generationPart,
  installCardRoutes,
  PART_ID,
  REPLY_ID,
  renderingJob,
  retryStartsNewJob,
  shownText,
  stageOf,
} from '../../test/mgch-card-scene'
import { chatText } from '../../test/mgch-spec'

vi.setConfig({ testTimeout: 30_000 })

afterEach(() => {
  closeChatApp()
})

const NOT_CONFIGURED = { category: 'not_configured', reason: chatText('mgen.error.not_configured') }
const RETRY_PATH = /^\/api\/v1\/conversations\/[^/]+\/messages\/[^/]+\/parts\/[^/]+\/retry$/

/** Opens the chat holding the reply to `/image a fox` that was refused `not_configured`: a part with no job. */
async function openRefusedReply(): Promise<{ daemon: ChatDaemon; app: RenderedApp }> {
  const opened = await openChatApp(`/chat/${CHAT_ID}`, {}, (d) => {
    retryStartsNewJob(d, installCardRoutes(d))
    forcedChat(d, [generationPart({ jobId: null, lastState: 'refused', refusal: NOT_CONFIGURED, requested: { mode: 'text_to_image', prompt: 'a fox' } })], { prompt: 'a fox' })
  })
  await chatShows('/image a fox')
  return opened
}

describe('the setup card in a reply', () => {
  it('MGCH-C-040.1 /image a fox with no ComfyUI address set shows a setup card with the not-configured text, Open Settings and Retry', async () => {
    await openRefusedReply()

    const setup = await screen.findByTestId('mgch.setup_card', undefined, { timeout: 3_000 })
    expect(shownText(setup.querySelector('[data-testid="mgch.setup_card.message"]'))).toBe(chatText('mgen.setup.not_configured'))
    expect(shownText(setup.querySelector('[data-testid="mgch.setup_card.open_settings"]'))).toBe(chatText('mgen.setup.open_settings'))
    expect(setup.querySelector('[data-testid="mgch.setup_card.retry"]'), 'Retry').not.toBeNull()
    expect(cards(), 'no progress card for a part with no job').toEqual([])
  })

  it('MGCH-C-040.2 activating Open Settings on the setup card opens Settings at the ComfyUI section', async () => {
    const { app } = await openRefusedReply()
    const openSettings = await screen.findByTestId('mgch.setup_card.open_settings', undefined, { timeout: 3_000 })

    fireEvent.click(focusTarget(openSettings))

    expect(await screen.findByTestId('settings.comfyui.section', undefined, { timeout: 10_000 })).toBeVisible()
    expect(app.location()).toMatch(/^\/settings\?/)
  })

  it('MGCH-C-040.4 Retry on the setup card posts the Retry of that part and the part becomes a progress card', async () => {
    const { daemon } = await openRefusedReply()
    const retry = await screen.findByTestId('mgch.setup_card.retry', undefined, { timeout: 3_000 })

    fireEvent.click(focusTarget(retry))

    await waitFor(() => expect(daemon.requestsTo('POST', RETRY_PATH)).toHaveLength(1), { timeout: 2_000 })
    expect(daemon.requestsTo('POST', RETRY_PATH)[0].path).toBe(`/api/v1/conversations/${CHAT_ID}/messages/${REPLY_ID}/parts/${PART_ID}/retry`)
    await daemon.publishJob(renderingJob('job-retry', 2, 20, 10))
    const card = await findCard()
    await waitFor(() => expect(stageOf(card)).toBe(chatText('mgen.stage.rendering', { step: 2, total: 20 })), { timeout: 2_000 })
    expect(screen.queryAllByTestId('mgch.setup_card'), 'the setup card is gone').toEqual([])
  })

  it('MGCH-C-040.5 a job that fails backend_unreachable shows the setup card with the unreachable text, and one that fails backend_failed a failed card', async () => {
    const unreachable = chatText('mgen.error.backend_unreachable')
    const backendFailed = chatText('mgen.error.backend_failed', { detail: 'out of memory' })
    const { daemon } = await openChatApp(`/chat/${CHAT_ID}`, {}, (d) => {
      installCardRoutes(d)
      chatOfForcedReplies(d, [
        generationPart({ partId: 'p-silent', jobId: 'j-silent', lastState: 'queued', requested: { mode: 'text_to_image', prompt: 'another fox' } }),
        generationPart({ partId: 'p-failed', jobId: 'j-failed', lastState: 'queued', requested: { mode: 'text_to_image', prompt: FOX } }),
      ])
      d.jobs.set('j-silent', jobSnapshot('j-silent', { state: 'starting', stage: 'starting_backend' }))
      d.jobs.set('j-failed', jobSnapshot('j-failed', { jobs_ahead: 1 }))
    })
    await chatShows('/image another fox')
    await waitFor(() => expect(cards()).toHaveLength(2), { timeout: 3_000 })

    await daemon.publishJob(endedJob('j-silent', 'failed', { category: 'backend_unreachable', reason: unreachable }))
    await daemon.publishJob(endedJob('j-failed', 'failed', { category: 'backend_failed', reason: backendFailed }))

    const setup = await screen.findByTestId('mgch.setup_card', undefined, { timeout: 2_000 })
    expect(shownText(setup.querySelector('[data-testid="mgch.setup_card.message"]'))).toBe(unreachable)
    expect(screen.queryAllByTestId('mgch.setup_card'), 'one setup card: backend_failed is not a setup failure').toHaveLength(1)
    expect(cards().map(stageOf)).toContain(chatText('mgen.state.failed', { reason: backendFailed }))
  })
})
