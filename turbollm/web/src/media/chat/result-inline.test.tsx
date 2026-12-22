// Done results inline in the reply and their Details (checks.md flow:mgch-inline-results, flow:mgch-result-details,
// flow:mgch-locale-numbers): an image at its own aspect ratio with its alt text, a video with controls that does not
// play by itself, every output of a job, the deleted marker, and the Details panel read from the Details route with
// numbers in the browser's locale. Runs the real app at the chat over the chat daemon (plan section 2,
// GenerationResult and ResultDetails; section 5, Details).
import { closeChatApp, openChatApp } from '../../test/mgch-chat-app'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { focusTarget } from '../../test/mgen-a11y'
import type { GenerationPartWire } from '../../test/mgch-chat-daemon'
import {
  CHAT_ID,
  chatShows,
  declaredAspect,
  endedJob,
  forcedChat,
  generationPart,
  installCardRoutes,
  JOB_ID,
  mediaRecord,
  PART_ID,
  shownText,
} from '../../test/mgch-card-scene'
import { chatText } from '../../test/mgch-spec'

vi.setConfig({ testTimeout: 30_000 })

afterEach(() => {
  closeChatApp()
  vi.restoreAllMocks()
})

type MediaItemWire = GenerationPartWire['mediaItems'][number]

/** Opens the chat holding the done forced reply to `/image <prompt>` whose job made `items`, each readable through the
 *  parent's media read as `records` says (default: a live record). */
async function openDoneReply(prompt: string, items: MediaItemWire[], records: Record<string, Record<string, unknown>> = {}, mode = 'text_to_image'): Promise<void> {
  await openChatApp(`/chat/${CHAT_ID}`, {}, (d) => {
    installCardRoutes(d)
    forcedChat(d, [generationPart({ lastState: 'done', mediaItems: items, requested: { mode, prompt } })], { prompt })
    d.jobs.set(JOB_ID, endedJob(JOB_ID, 'done', { mediaIds: items.map((item) => item.id) }))
    for (const item of items) {
      d.media_items.set(item.id, records[item.id] ?? mediaRecord(item.id, { type: item.type, width: item.width, height: item.height, durationS: item.durationS, prompt }))
    }
    d.details.set(PART_ID, DETAILS)
  })
  await chatShows(`/image ${prompt}`)
}

/** The image a result's test ID marks: the element itself, or the image inside it. */
function imageIn(element: HTMLElement): HTMLImageElement {
  const image = element instanceof HTMLImageElement ? element : element.querySelector('img')
  if (!image) throw new Error(`${element.getAttribute('data-testid')} holds no image`)
  return image
}

/** The video a result's test ID marks: the element itself, or the video inside it. */
function videoIn(element: HTMLElement): HTMLVideoElement {
  const video = element instanceof HTMLVideoElement ? element : element.querySelector('video')
  if (!video) throw new Error(`${element.getAttribute('data-testid')} holds no video`)
  return video
}

/** The Details route's answer (plan section 5): the parent's job record and the media views. The job was submitted
 *  with an empty seed and the negative prompt "blurry", which its workflow ignores. */
const DETAILS = {
  job: {
    id: JOB_ID,
    mode: 'text_to_image',
    requested: { prompt: 'a red fox', negative_prompt: 'blurry', seed: null, steps: 20 },
    resolved: { seed: 1234567, steps: 20, width: 1024, height: 768 },
    workflow: { name: 'flux-dev-turbo', version: '3b' },
    ignored_fields: ['negative_prompt'],
    media_ids: ['m-1'],
  },
  media: [mediaRecord('m-1', { width: 1024, height: 768 })],
}

describe('done results inline', () => {
  it('MGCH-C-037.1 a done image job shows the image inline at its aspect ratio with the image alt text', async () => {
    await openDoneReply('a wide field', [{ id: 'm-wide', type: 'image', width: 1920, height: 1080 }])

    const image = imageIn(await screen.findByTestId('mgch.result.image', undefined, { timeout: 3_000 }))

    expect(image).toHaveAttribute('alt', chatText('mgch.result.image_alt', { prompt: 'a wide field' }))
    const aspect = declaredAspect(image) ?? declaredAspect(screen.getByTestId('mgch.result.image'))
    expect(aspect, 'the declared width over height').not.toBeNull()
    expect(aspect as number).toBeCloseTo(16 / 9, 2)
  })

  it('MGCH-C-037.2 a done video job shows a video with play controls that does not start playing by itself', async () => {
    await openDoneReply('waves', [{ id: 'm-video', type: 'video', width: 1280, height: 720, durationS: 2 }], {}, 'text_to_video')

    const video = videoIn(await screen.findByTestId('mgch.result.video', undefined, { timeout: 3_000 }))

    expect(video.controls, 'play controls').toBe(true)
    expect(video.autoplay, 'autoplay').toBe(false)
    expect(video.paused, 'paused').toBe(true)
    expect(video.currentTime).toBe(0)
    expect(video).toHaveAccessibleName(chatText('mgch.result.video_label', { prompt: 'waves' }))
  })

  it('MGCH-C-037.3 a job with two outputs shows both images in the reply', async () => {
    await openDoneReply('two foxes', [
      { id: 'm-1', type: 'image', width: 1024, height: 768 },
      { id: 'm-2', type: 'image', width: 1024, height: 768 },
    ])

    await waitFor(() => expect(screen.queryAllByTestId('mgch.result.image')).toHaveLength(2), { timeout: 3_000 })
  })

  it('MGCH-C-037.4 a deleted item shows the deleted marker in its place', async () => {
    await openDoneReply('a red fox', [{ id: 'm-1', type: 'image', width: 1024, height: 768 }], { 'm-1': mediaRecord('m-1', { deleted: true }) })

    const deleted = await screen.findByTestId('mgch.result.deleted', undefined, { timeout: 3_000 })

    expect(shownText(deleted)).toBe(chatText('mgen.media.deleted'))
    expect(screen.queryAllByTestId('mgch.result.image')).toEqual([])
  })
})

/** Opens Details on the done result and returns the panel's text. */
async function detailsText(): Promise<string> {
  fireEvent.click(focusTarget(await screen.findByTestId('mgch.result.details', undefined, { timeout: 3_000 })))
  return shownText(await screen.findByTestId('mgch.result.details_panel', undefined, { timeout: 2_000 }))
}

/** Opens a browser whose locale is `locale`. */
function browserLocale(locale: string): void {
  vi.spyOn(navigator, 'language', 'get').mockReturnValue(locale)
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue([locale])
}

describe('result Details', () => {
  it('MGCH-C-038.1 Details of a job submitted with an empty seed shows the seed the backend used', async () => {
    browserLocale('en-US')
    await openDoneReply('a red fox', [{ id: 'm-1', type: 'image', width: 1024, height: 768 }])

    const details = await detailsText()

    expect(details).toContain(chatText('mgch.panel.seed'))
    expect(details).toContain(new Intl.NumberFormat('en-US').format(1234567))
  })

  it('MGCH-C-038.2 Details lists the workflow name and version, the ignored negative prompt, and the mode, prompt, negative prompt, size and steps', async () => {
    browserLocale('en-US')
    await openDoneReply('a red fox', [{ id: 'm-1', type: 'image', width: 1024, height: 768 }])

    const details = await detailsText()

    expect(details).toContain('flux-dev-turbo')
    expect(details).toContain('3b')
    expect(details).toContain(chatText('mgch.panel.negative_prompt'))
    expect(details, 'the ignored field marked as not used by this workflow').toContain(chatText('mgch.panel.field_unused'))
    expect(details).toContain(chatText('mgch.panel.mode_image'))
    expect(details).toContain('a red fox')
    expect(details).toContain('blurry')
    expect(details).toContain(new Intl.NumberFormat('en-US').format(1024))
    expect(details).toContain('768')
    expect(details).toContain(chatText('mgch.panel.steps'))
    expect(details).toContain('20')
  })

  it('MGCH-C-070.2 in de-DE Details groups the seed 1234567 and the size 1024 with dots; en-US groups them with commas', async () => {
    browserLocale('de-DE')
    await openDoneReply('a red fox', [{ id: 'm-1', type: 'image', width: 1024, height: 768 }])
    const german = await detailsText()
    closeChatApp()
    vi.restoreAllMocks()

    browserLocale('en-US')
    await openDoneReply('a red fox', [{ id: 'm-1', type: 'image', width: 1024, height: 768 }])
    const english = await detailsText()

    expect(german).toContain('1.234.567')
    expect(german).toContain('1.024')
    expect(english).toContain('1,234,567')
    expect(english).not.toContain('1.234.567')
  })
})
