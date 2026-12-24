// flow:mgch-card-done-title (MGCH-C-039.1 to .5): once a job is done the card's title names the result (Image or Video)
// in place of the generating title, at once on a reopened chat and on a fork's copy; a card that ended otherwise shows
// its state text and no longer reads as generating. Runs the real app at the chat over the chat daemon; every title the
// card shows is sampled from the DOM as it changes, so a generating title shown for a moment is caught.
import { closeChatApp, openChatApp } from '../../test/mgch-chat-app'
import { waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CHAT_ID,
  chatMediaItem,
  chatShows,
  endedJob,
  findCard,
  FOX,
  forcedChat,
  generationPart,
  inCard,
  installCardRoutes,
  JOB_ID,
  PART_ID,
  REPLY_ID,
  renderingJob,
  shownText,
  stageOf,
} from '../../test/mgch-card-scene'
import { chatText } from '../../test/mgch-spec'

vi.setConfig({ testTimeout: 30_000 })

afterEach(() => {
  closeChatApp()
  vi.restoreAllMocks()
})

/** Every text `mgch.card.title` shows from now on, as the DOM changes. Started before the app renders, it holds the
 *  first title shown too. */
function sampleTitles(): { samples: string[]; stop: () => void } {
  const samples: string[] = []
  const sample = () => {
    for (const title of document.querySelectorAll('[data-testid="mgch.card.title"]')) {
      const text = shownText(title)
      if (samples.at(-1) !== text) samples.push(text)
    }
  }
  const observer = new MutationObserver(sample)
  observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true })
  return { samples, stop: () => observer.disconnect() }
}

function titleOf(card: HTMLElement): string {
  return shownText(inCard(card, 'mgch.card.title'))
}

const doneImage = { id: 'm-1', type: 'image' as const, width: 1024, height: 768 }

describe('the card title once its job ended', () => {
  it('MGCH-C-039.1 vector:mgch_card_view/cv-004 cv-019 an image card reads the generating title while rendering and the image done title as soon as the job is done, never the generating title after', async () => {
    const { daemon } = await openChatApp(`/chat/${CHAT_ID}`, {}, (d) => {
      installCardRoutes(d)
      forcedChat(d, [generationPart({ lastState: 'rendering' })])
      d.jobs.set(JOB_ID, renderingJob(JOB_ID, 5, 20, 25))
      d.seed(chatMediaItem('m-1'))
    })
    await chatShows(`/image ${FOX}`)
    const card = await findCard()
    await waitFor(() => expect(stageOf(card)).toBe(chatText('mgen.stage.rendering', { step: 5, total: 20 })), { timeout: 2_000 })
    expect(titleOf(card), 'while rendering').toBe(chatText('mgch.card.title_image'))

    const sampler = sampleTitles()
    await daemon.publishJob(endedJob(JOB_ID, 'done', { mediaIds: ['m-1'] }))

    await waitFor(() => expect(titleOf(card)).toBe(chatText('mgch.card.title_image_done')), { timeout: 1_000 })
    sampler.stop()
    const afterDone = sampler.samples.slice(sampler.samples.indexOf(chatText('mgch.card.title_image_done')))
    expect(afterDone, 'titles shown after the done title').not.toContain(chatText('mgch.card.title_image'))
  })

  it('MGCH-C-039.2 vector:mgch_card_view/cv-017 a done text to video card reads the video done title', async () => {
    const { daemon } = await openChatApp(`/chat/${CHAT_ID}`, {}, (d) => {
      installCardRoutes(d)
      forcedChat(d, [generationPart({ lastState: 'rendering', requested: { mode: 'text_to_video', prompt: 'waves' } })], { prompt: 'waves' })
      d.jobs.set(JOB_ID, renderingJob(JOB_ID, 5, 20, 25))
      d.seed(chatMediaItem('m-v', { type: 'video', width: 832, height: 480, durationS: 2, prompt: 'waves' }))
    })
    await chatShows('/image waves')
    const card = await findCard()
    expect(titleOf(card), 'while rendering').toBe(chatText('mgch.card.title_video'))

    await daemon.publishJob(endedJob(JOB_ID, 'done', { mediaIds: ['m-v'] }))

    await waitFor(() => expect(titleOf(card)).toBe(chatText('mgch.card.title_video_done')), { timeout: 1_000 })
  })

  it('MGCH-C-039.3 vector:mgch_card_view/cv-018 a chat reopened after its image job was done shows the image done title at once and never the generating title', async () => {
    const sampler = sampleTitles()
    await openChatApp(`/chat/${CHAT_ID}`, {}, (d) => {
      installCardRoutes(d)
      forcedChat(d, [generationPart({ lastState: 'done', mediaItems: [doneImage] })])
      d.jobs.set(JOB_ID, endedJob(JOB_ID, 'done', { mediaIds: ['m-1'] }))
      d.seed(chatMediaItem('m-1'))
    })
    await chatShows(`/image ${FOX}`)
    const card = await findCard()

    await waitFor(() => expect(titleOf(card)).toBe(chatText('mgch.card.title_image_done')), { timeout: 1_000 })
    sampler.stop()
    expect(sampler.samples[0], 'the first title the reopened card showed').toBe(chatText('mgch.card.title_image_done'))
    expect(sampler.samples, 'every title the reopened card showed').not.toContain(chatText('mgch.card.title_image'))
  })

  it('MGCH-C-039.4 vector:mgch_card_view/cv-005 cv-020 a card cancelled while rendering shows the cancelled state and no longer reads the generating title', async () => {
    const { daemon } = await openChatApp(`/chat/${CHAT_ID}`, {}, (d) => {
      installCardRoutes(d)
      forcedChat(d, [generationPart({ lastState: 'rendering' })])
      d.jobs.set(JOB_ID, renderingJob(JOB_ID, 5, 20, 25))
    })
    await chatShows(`/image ${FOX}`)
    const card = await findCard()
    expect(titleOf(card), 'while rendering').toBe(chatText('mgch.card.title_image'))

    const sampler = sampleTitles()
    await daemon.publishJob(endedJob(JOB_ID, 'cancelled'))

    await waitFor(() => expect(stageOf(card)).toBe(chatText('mgen.state.cancelled')), { timeout: 2_000 })
    await waitFor(() => expect(titleOf(card)).not.toBe(chatText('mgch.card.title_image')), { timeout: 1_000 })
    sampler.stop()
    expect(sampler.samples.at(-1), 'the title after the end').not.toBe(chatText('mgch.card.title_image'))
  })

  it("MGCH-C-039.5 vector:mgch_card_view/cv-015 a fork's copied card whose job is done reads the image done title", async () => {
    await openChatApp('/chat/fork-1', {}, (d) => {
      installCardRoutes(d)
      forcedChat(d, [generationPart({ lastState: 'done', mediaItems: [doneImage] })])
      forcedChat(d, [generationPart({ kind: 'reference', lastState: 'done', mediaItems: [doneImage], source: { conversation: CHAT_ID, message: REPLY_ID, partId: PART_ID } })], { convId: 'fork-1' })
      d.jobs.set(JOB_ID, endedJob(JOB_ID, 'done', { mediaIds: ['m-1'] }))
      d.seed(chatMediaItem('m-1'))
    })
    await chatShows(`/image ${FOX}`)
    const copied = await findCard()

    await waitFor(() => expect(titleOf(copied)).toBe(chatText('mgch.card.title_image_done')), { timeout: 1_000 })
  })
})
