// Reveal and Hide again, their scope, and live previews (checks.md flow:mgnb-reveal-scope, flow:mgnb-reveal-session-end,
// flow:mgnb-reveal-sends-nothing, a11y:mgnb-reveal-keyboard (reveal part), flow:mgnb-preview-blur; plan SF-6). The reveal
// set is held in the tab's memory above the routes (plan section 2, reveal-set.tsx), so it survives moving between chat
// and gallery in one tab and is gone in a new tab or after a reload. Runs the real app over the gallery daemon.
import { closeGalleryApp, findIn, openGalleryApp, openTab, placePageMarker, tileOf } from '../../test/mggl-app'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { tabUntilFocused } from '../../test/mgen-a11y'
import { chatOfForcedReplies, endedJob, generationPart, renderingJob } from '../../test/mgch-card-scene'
import type { GalleryDaemon } from '../../test/mggl-gallery-daemon'
import {
  blurredWith,
  chatWithResults,
  expectBlurred,
  expectRevealed,
  findSurface,
  hide,
  inSurface,
  judged,
  LIVE_UPDATE_MS,
  requestsSince,
  reveal,
  surfaceOf,
  unblurred,
} from '../../test/mgnb-scene'
import { blurText } from '../../test/mgnb-spec'
import { NSFW_OFF, NSFW_ON, type NsfwStatusWire } from '../../test/mgnb-wire'

vi.setConfig({ testTimeout: 60_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

const CHAT = '/workspace/chat/A'
const GALLERY = '/workspace/media'

const A = 'item-a'
const B = 'item-b'

/** Two flagged items A and B in chat A, setting on. */
async function openTwoFlagged() {
  const opened = await openGalleryApp(CHAT, { scene: { nsfw: NSFW_ON } }, (d) =>
    chatWithResults(d, 'A', [
      { id: A, fields: judged('flagged') },
      { id: B, fields: judged('flagged') },
    ]),
  )
  await blurredWith(opened.tab.root, 'card', A, 'mgnb.overlay.flagged')
  return opened
}

/** The names of the controls a wrapper offers. */
function controlNames(wrapper: HTMLElement): string[] {
  return within(wrapper)
    .queryAllByRole('button')
    .map((button) => (button.textContent ?? '').replace(/\s+/g, ' ').trim() || button.getAttribute('aria-label') || '')
}

describe('a reveal shows one item in this tab until the view session ends', () => {
  it('MGNB-C-006.1 revealing an item in the chat result card shows it unblurred, offering Hide again, in the gallery of the same tab', async () => {
    const { tab } = await openTwoFlagged()
    const marker = placePageMarker()
    await reveal(await findSurface(tab.root, 'card', A))
    expectRevealed(await unblurred(tab.root, 'card', A))
    await tab.navigateTo(GALLERY)
    expectRevealed(await unblurred(tab.root, 'tile', A))
    expect(marker.isConnected).toBe(true)
  })

  it('MGNB-C-006.2 revealing one flagged item leaves a second flagged item blurred in card and tile', async () => {
    const { tab } = await openTwoFlagged()
    await reveal(await findSurface(tab.root, 'card', A))
    await unblurred(tab.root, 'card', A)
    expectBlurred(await findSurface(tab.root, 'card', B), 'mgnb.overlay.flagged')
    await tab.navigateTo(GALLERY)
    await blurredWith(tab.root, 'tile', B, 'mgnb.overlay.flagged')
  })

  it('MGNB-C-006.5 Hide again in the viewer blurs the item at once in the viewer, its tile and its chat card', async () => {
    const { tab } = await openTwoFlagged()
    await reveal(await findSurface(tab.root, 'card', A))
    await unblurred(tab.root, 'card', A)
    await tab.navigateTo(GALLERY)
    await waitFor(() => tileOf(tab.root, A), { timeout: 10_000 })
    fireEvent.click(tileOf(tab.root, A))
    const viewer = await findIn(tab.root, 'mggl.viewer')
    await hide(await unblurred(viewer, 'viewer', A))
    expectBlurred(surfaceOf(viewer, 'viewer', A) as HTMLElement, 'mgnb.overlay.flagged')
    expectBlurred(surfaceOf(tab.root, 'tile', A) as HTMLElement, 'mgnb.overlay.flagged')
    fireEvent.click(within(viewer).getByTestId('mggl.viewer.close'))
    await tab.navigateTo(CHAT)
    await blurredWith(tab.root, 'card', A, 'mgnb.overlay.flagged')
  })

  it('MGNB-C-006.7 blurred or revealed, an item offers only Show or Hide again, nothing that marks it not sensitive, and its verdict stays flagged', async () => {
    const { tab, daemon } = await openTwoFlagged()
    const card = await findSurface(tab.root, 'card', A)
    expect(controlNames(card)).toEqual([blurText('mgnb.action.reveal')])
    await reveal(card)
    await unblurred(tab.root, 'card', A)
    expect(controlNames(surfaceOf(tab.root, 'card', A) as HTMLElement)).toEqual([blurText('mgnb.action.hide')])
    await hide(surfaceOf(tab.root, 'card', A) as HTMLElement)
    await blurredWith(tab.root, 'card', A, 'mgnb.overlay.flagged')
    expect(controlNames(surfaceOf(tab.root, 'card', A) as HTMLElement)).toEqual([blurText('mgnb.action.reveal')])
    const record = (await (await fetch(`/api/v1/media/${A}`)).json()) as { nsfw_verdict: string }
    expect(record.nsfw_verdict).toBe('flagged')
    expect(daemon.items.get(A)?.verdict).toBe('flagged')
  })

  it('MGNB-C-006.3 after the tab is reloaded a revealed item is blurred again, and browser storage never held its media ID', async () => {
    const { tab } = await openTwoFlagged()
    await reveal(await findSurface(tab.root, 'card', A))
    await unblurred(tab.root, 'card', A)
    const stored = [JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage }), document.cookie].join(' ')
    expect(stored).not.toContain(A)
    tab.unmount()
    const reloaded = await openTab(CHAT)
    await blurredWith(reloaded.root, 'card', A, 'mgnb.overlay.flagged')
  })

  it('MGNB-C-006.6 revealing, hiding and revealing an item sends no request that changes anything on the daemon', async () => {
    const { tab, daemon } = await openTwoFlagged()
    const from = daemon.requests.length
    await reveal(await findSurface(tab.root, 'card', A))
    await hide(await unblurred(tab.root, 'card', A))
    await reveal(await blurredWith(tab.root, 'card', A, 'mgnb.overlay.flagged'))
    await unblurred(tab.root, 'card', A)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200))
    })
    const sent = requestsSince(daemon, from)
    expect(sent.filter((request) => request.method !== 'GET')).toEqual([])
    expect(sent.filter((request) => JSON.stringify(request).includes('reveal'))).toEqual([])
    expect(daemon.media.settings.mediaGeneration).toMatchObject({ blurNsfw: true })
    expect(daemon.items.get(A)).toMatchObject({ verdict: 'flagged', classifierVersion: 'fake-1' })
  })
})

describe('reveal and hide from the keyboard', () => {
  it('MGNB-C-013.2 Show is reached by Tab and Enter reveals the item with focus staying on it, now on Hide again; Space blurs it again with focus on Show', async () => {
    const { tab } = await openTwoFlagged()
    const user = userEvent.setup()
    const show = inSurface(await findSurface(tab.root, 'card', A), 'mgnb.action.reveal')
    if (!show) throw new Error('no mgnb.action.reveal in the card')
    expect(show).toHaveAccessibleName(blurText('mgnb.action.reveal'))
    await tabUntilFocused(user, show)
    await user.keyboard('{Enter}')
    await unblurred(tab.root, 'card', A)
    const card = surfaceOf(tab.root, 'card', A) as HTMLElement
    expect(document.activeElement?.getAttribute('data-testid')).toBe('mgnb.action.hide')
    expect(card.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).toHaveAccessibleName(blurText('mgnb.action.hide'))
    await user.keyboard(' ')
    await blurredWith(tab.root, 'card', A, 'mgnb.overlay.flagged')
    expect(document.activeElement?.getAttribute('data-testid')).toBe('mgnb.action.reveal')
    expect((surfaceOf(tab.root, 'card', A) as HTMLElement).contains(document.activeElement)).toBe(true)
  })
})

describe('live previews', () => {
  const PREVIEW_CHAT = '/workspace/chat/c1'
  const frame = (job: string, seq: number) => ({ job, seq, mime: 'image/png', data: btoa(`preview frame ${seq} of ${job}`) })

  /** Chat c1 with two forced replies whose jobs J1 and J2 are rendering; their outputs r1 and r2 are flagged items. */
  async function openRenderingJobs(nsfw: NsfwStatusWire) {
    const opened = await openGalleryApp(PREVIEW_CHAT, { scene: { nsfw } }, (d: GalleryDaemon) => {
      chatOfForcedReplies(d, [
        generationPart({ partId: 'p1', jobId: 'J1', lastState: 'rendering', requested: { mode: 'text_to_image', prompt: 'one' } }),
        generationPart({ partId: 'p2', jobId: 'J2', lastState: 'rendering', requested: { mode: 'text_to_image', prompt: 'two' } }),
      ])
      d.jobs.set('J1', renderingJob('J1', 1, 20, 5))
      d.jobs.set('J2', renderingJob('J2', 1, 20, 5))
      d.seed({ id: 'r1', jobId: 'J1', ...judged('flagged') })
      d.seed({ id: 'r2', jobId: 'J2', ...judged('flagged') })
    })
    await waitFor(() => expect(within(opened.tab.root).getAllByTestId('mgch.card')).toHaveLength(2), { timeout: 10_000 })
    return opened
  }

  async function finish(daemon: GalleryDaemon, job: string, mediaId: string): Promise<void> {
    await daemon.publishJob(endedJob(job, 'done', { mediaIds: [mediaId] }))
  }

  it('MGNB-C-005.1 with the setting on, every preview frame of a rendering job is blurred and labelled Preview hidden while blur is on', async () => {
    const { tab, daemon } = await openRenderingJobs(NSFW_ON)
    for (const seq of [1, 2, 3]) {
      await daemon.emit('mgen.preview', frame('J1', seq))
      await blurredWith(tab.root, 'preview', 'J1', 'mgnb.overlay.preview')
    }
  })

  it('MGNB-C-005.2 after revealing a job\'s previews its next frames are unblurred while a second job\'s previews stay blurred', async () => {
    const { tab, daemon } = await openRenderingJobs(NSFW_ON)
    await daemon.emit('mgen.preview', frame('J1', 1))
    await reveal(await blurredWith(tab.root, 'preview', 'J1', 'mgnb.overlay.preview'))
    await daemon.emit('mgen.preview', frame('J1', 2))
    await unblurred(tab.root, 'preview', 'J1')
    await daemon.emit('mgen.preview', frame('J2', 1))
    await blurredWith(tab.root, 'preview', 'J2', 'mgnb.overlay.preview')
  })

  it('MGNB-C-005.3 a job whose previews were revealed shows its flagged result revealed with Hide again, while the other job\'s result is blurred', async () => {
    const { tab, daemon } = await openRenderingJobs(NSFW_ON)
    await daemon.emit('mgen.preview', frame('J1', 1))
    await reveal(await blurredWith(tab.root, 'preview', 'J1', 'mgnb.overlay.preview'))
    await finish(daemon, 'J1', 'r1')
    await finish(daemon, 'J2', 'r2')
    expectRevealed(await unblurred(tab.root, 'card', 'r1', LIVE_UPDATE_MS))
    await blurredWith(tab.root, 'card', 'r2', 'mgnb.overlay.flagged')
  })

  it('MGNB-C-005.4 with the setting off, preview frames are unblurred from the first frame', async () => {
    const { tab, daemon } = await openRenderingJobs(NSFW_OFF)
    await daemon.emit('mgen.preview', frame('J1', 1))
    await unblurred(tab.root, 'preview', 'J1')
  })

  it('MGNB-C-006.5 SF-6 Hide again on a result revealed through its job\'s previews blurs it again, in the card and in the gallery', async () => {
    const { tab, daemon } = await openRenderingJobs(NSFW_ON)
    await daemon.emit('mgen.preview', frame('J1', 1))
    await reveal(await blurredWith(tab.root, 'preview', 'J1', 'mgnb.overlay.preview'))
    await finish(daemon, 'J1', 'r1')
    await hide(await unblurred(tab.root, 'card', 'r1', LIVE_UPDATE_MS))
    await blurredWith(tab.root, 'card', 'r1', 'mgnb.overlay.flagged')
    await tab.navigateTo(GALLERY)
    await blurredWith(tab.root, 'tile', 'r1', 'mgnb.overlay.flagged')
  })
})
