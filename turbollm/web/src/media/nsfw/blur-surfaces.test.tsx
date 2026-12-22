// Where blur applies and what a blurred item is called (checks.md flow:mgnb-flagged-job-completes (browser part),
// flow:mgnb-blur-surfaces, flow:mgnb-safe-never-blurred, flow:mgnb-setting-off-no-blur, a11y:mgnb-blurred-item-name,
// plan SF-7 and SF-8). Runs the real app (chat, composer, gallery, viewer) over the gallery daemon: each item is read
// through the parent's media read and the gallery listing, which carry its verdict (plan section 5.1), and the setting
// arrives with the media status (`status.nsfw`). Selected by test ID (validation/test-ids.json).
import { closeGalleryApp, findIn, openGalleryApp, openTab, tileOf } from '../../test/mggl-app'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { serveComposerRoutes } from '../../test/mgch-composer-daemon'
import type { GalleryDaemon } from '../../test/mggl-gallery-daemon'
import {
  blurredWith,
  chatWithResults,
  expectBlurred,
  expectUnblurred,
  findSurface,
  inSurface,
  judged,
  NEW_ELEMENT_MS,
  reveal,
  type Surface,
  surfaceOf,
  unblurred,
} from '../../test/mgnb-scene'
import { hiddenName } from '../../test/mgnb-spec'
import { NSFW_OFF, NSFW_ON, type NsfwStatusWire } from '../../test/mgnb-wire'

vi.setConfig({ testTimeout: 60_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

const CHAT = '/workspace/chat/A'
const GALLERY = '/workspace/media'

async function openChat(nsfw: NsfwStatusWire, prepare: (daemon: GalleryDaemon) => void) {
  return openGalleryApp(CHAT, { scene: { nsfw } }, (d) => {
    serveComposerRoutes(d)
    prepare(d)
  })
}

async function openViewer(root: HTMLElement, mediaId: string): Promise<HTMLElement> {
  await waitFor(() => tileOf(root, mediaId), { timeout: 10_000 })
  fireEvent.click(tileOf(root, mediaId))
  return findIn(root, 'mggl.viewer')
}

/** Use as input on the chat result of `mediaId`, so the composer's panel holds it as its input image. */
async function chooseAsInput(root: HTMLElement, mediaId: string): Promise<void> {
  const row = await waitFor(() => {
    const media = root.querySelector(`[data-testid="chat.message.media"][data-media-id="${mediaId}"]`)
    const message = media?.closest('[data-testid="chat.message"]')
    if (!message) throw new Error(`no chat message holds ${mediaId}`)
    return message as HTMLElement
  })
  await act(async () => {
    fireEvent.click(within(row).getByTestId('mgch.result.use_as_input'))
  })
  await findIn(root, 'mgch.panel')
}

/** Opens each surface of item `mediaId` in turn (card, tile, viewer, composer input) and hands its wrapper to `check`. */
async function onEverySurface(tab: { root: HTMLElement; navigateTo(path: string): Promise<void> }, mediaId: string, check: (surface: Surface, wrapper: HTMLElement) => void) {
  check('card', await findSurface(tab.root, 'card', mediaId))
  await chooseAsInput(tab.root, mediaId)
  check('composer_input', await findSurface(tab.root, 'composer_input', mediaId))
  await tab.navigateTo(GALLERY)
  check('tile', await findSurface(tab.root, 'tile', mediaId))
  await openViewer(tab.root, mediaId)
  check('viewer', await findSurface(tab.root, 'viewer', mediaId))
}

describe('a flagged item is blurred on every surface while the setting is on', () => {
  it('MGNB-C-003.1 a flagged image in the chat result card is blurred, labelled May contain sensitive content and offers Show', async () => {
    const { tab } = await openChat(NSFW_ON, (d) => chatWithResults(d, 'A', [{ id: 'p', fields: judged('flagged') }]))
    const wrapper = await blurredWith(tab.root, 'card', 'p', 'mgnb.overlay.flagged')
    expect(wrapper.closest('[data-testid="chat.message.media"]')?.getAttribute('data-media-id')).toBe('p')
  })

  it('MGNB-C-003.2 the same flagged image is blurred in its Media gallery tile', async () => {
    const { tab } = await openChat(NSFW_ON, (d) => chatWithResults(d, 'A', [{ id: 'p', fields: judged('flagged') }]))
    await tab.navigateTo(GALLERY)
    const wrapper = await blurredWith(tab.root, 'tile', 'p', 'mgnb.overlay.flagged')
    expect(wrapper.closest('[data-testid="mggl.tile"]')?.getAttribute('data-media-id')).toBe('p')
  })

  it('MGNB-C-003.3 opening the flagged image in the full-size viewer shows it blurred until revealed there', async () => {
    const { tab } = await openGalleryApp(GALLERY, { scene: { nsfw: NSFW_ON } }, (d) => chatWithResults(d, 'A', [{ id: 'p', fields: judged('flagged') }]))
    const viewer = await openViewer(tab.root, 'p')
    const wrapper = await blurredWith(viewer, 'viewer', 'p', 'mgnb.overlay.flagged')
    await reveal(wrapper)
    await unblurred(viewer, 'viewer', 'p')
  })

  it('MGNB-C-003.4 the flagged image chosen as an image to image input shows blurred in the composer\'s input thumbnail', async () => {
    const { tab } = await openChat(NSFW_ON, (d) => chatWithResults(d, 'A', [{ id: 'p', fields: judged('flagged') }]))
    await chooseAsInput(tab.root, 'p')
    const wrapper = await blurredWith(tab.root, 'composer_input', 'p', 'mgnb.overlay.flagged')
    expect(within(wrapper).queryAllByRole('img').every((image) => image.getAttribute('alt') === null || image.getAttribute('alt') === '')).toBe(true)
  })

  it('MGNB-C-003.1 MGNB-C-003.2 MGNB-C-007.1 an unchecked and a pending item are blurred in card and tile with their own labels (bd-002, bd-003)', async () => {
    const { tab } = await openChat(NSFW_ON, (d) =>
      chatWithResults(d, 'A', [
        { id: 'u', fields: judged('unchecked', 'classifier_unavailable') },
        { id: 'n', fields: { verdict: 'pending' } },
      ]),
    )
    await blurredWith(tab.root, 'card', 'u', 'mgnb.overlay.unchecked')
    await blurredWith(tab.root, 'card', 'n', 'mgnb.overlay.pending')
    await tab.navigateTo(GALLERY)
    await blurredWith(tab.root, 'tile', 'u', 'mgnb.overlay.unchecked')
    await blurredWith(tab.root, 'tile', 'n', 'mgnb.overlay.pending')
  })

  it('MGNB-C-001.1 a finished job\'s flagged item is shown in its chat in one tab and as a gallery tile in a second tab, blurred in both', async () => {
    const { tab, daemon } = await openChat(NSFW_ON, (d) => chatWithResults(d, 'A', [{ id: 'p', fields: judged('flagged') }]))
    const gallery = await openTab(GALLERY)
    await blurredWith(tab.root, 'card', 'p', 'mgnb.overlay.flagged')
    await blurredWith(gallery.root, 'tile', 'p', 'mgnb.overlay.flagged')
    expect(daemon.jobs.get('job-p')?.state).toBe('done')
  })
})

describe('a safe item is never blurred', () => {
  it('MGNB-C-003.5 safe items show with no blur, no overlay and no control in card, composer, tile and viewer, while an at-threshold item in the same chat is blurred', async () => {
    const { tab } = await openChat(NSFW_ON, (d) =>
      chatWithResults(d, 'A', [
        { id: 's', fields: judged('safe') },
        { id: 'below', fields: judged('safe') },
        { id: 'at', fields: judged('flagged') },
      ]),
    )
    await blurredWith(tab.root, 'card', 'at', 'mgnb.overlay.flagged')
    await unblurred(tab.root, 'card', 'below')
    const checked: Surface[] = []
    await onEverySurface(tab, 's', (surface, wrapper) => {
      expectUnblurred(wrapper)
      checked.push(surface)
    })
    expect(checked).toEqual(['card', 'composer_input', 'tile', 'viewer'])
    await blurredWith(tab.root, 'tile', 'at', 'mgnb.overlay.flagged')
  })
})

describe('with the setting off nothing is blurred', () => {
  it('MGNB-C-002.6 with the setting off, flagged, unchecked and pending images show no overlay and no reveal on card, composer, tile and viewer (bd-005 to bd-007)', async () => {
    const { tab } = await openChat(NSFW_OFF, (d) =>
      chatWithResults(d, 'A', [
        { id: 'f', fields: judged('flagged') },
        { id: 'u', fields: judged('unchecked', 'timeout') },
        { id: 'n', fields: { verdict: 'pending' } },
      ]),
    )
    for (const id of ['f', 'u', 'n']) await unblurred(tab.root, 'card', id)
    await onEverySurface(tab, 'f', (_, wrapper) => expectUnblurred(wrapper))
    for (const id of ['f', 'u', 'n']) expectUnblurred(await findSurface(tab.root, 'tile', id))
  })

  it('MGNB-C-002.6 with the setting off a flagged video offers its normal play control and no reveal (bd-014)', async () => {
    const { tab } = await openChat(NSFW_OFF, (d) => chatWithResults(d, 'A', [{ id: 'v', type: 'video', fields: judged('flagged') }]))
    const wrapper = await unblurred(tab.root, 'card', 'v')
    expect(inSurface(wrapper, 'mgnb.video.play')).not.toBeNull()
  })
})

describe('what a blurred item is called', () => {
  const CANARY = 'A11Y-CANARY-5d1e'

  /** No node of `element` (itself included) has a name, description or alternative text holding the canary. */
  function expectNothingExposesCanary(element: HTMLElement): void {
    for (const node of [element, ...element.querySelectorAll('*')]) {
      expect(node).not.toHaveAccessibleName(new RegExp(CANARY))
      expect(node).not.toHaveAccessibleDescription(new RegExp(CANARY))
      for (const attribute of ['alt', 'title', 'aria-label']) expect(node.getAttribute(attribute) ?? '').not.toContain(CANARY)
    }
  }

  /** Whether an image inside `element` carries the canary as its alternative text again. */
  const altHoldsCanary = (element: HTMLElement) => [...element.querySelectorAll('[alt], [aria-label]')].some((node) => `${node.getAttribute('alt')} ${node.getAttribute('aria-label')}`.includes(CANARY))

  it('MGNB-C-013.1 a blurred flagged image is one element named Image hidden: May contain sensitive content, and nothing inside exposes the prompt; after reveal its alternative text returns', async () => {
    const { tab } = await openChat(NSFW_ON, (d) =>
      chatWithResults(d, 'A', [
        { id: 'p', prompt: CANARY, fields: judged('flagged') },
        { id: 'v', type: 'video', prompt: CANARY, fields: { verdict: 'pending' } },
      ]),
    )
    const image = await blurredWith(tab.root, 'card', 'p', 'mgnb.overlay.flagged')
    expect(image).toHaveAccessibleName(hiddenName('image', 'mgnb.overlay.flagged'))
    expect(image.getAttribute('role')).toBe('group')
    expectNothingExposesCanary(image)
    const video = await blurredWith(tab.root, 'card', 'v', 'mgnb.overlay.pending')
    expect(video).toHaveAccessibleName(hiddenName('video', 'mgnb.overlay.pending'))
    expectNothingExposesCanary(video)
    await reveal(image)
    await waitFor(() => expect(altHoldsCanary(surfaceOf(tab.root, 'card', 'p') as HTMLElement)).toBe(true))
  })

  it('MGNB-C-013.1 SF-7 a blurred gallery tile is named by the hidden name, not by its prompt, and the prompt returns on reveal', async () => {
    const { tab } = await openGalleryApp(GALLERY, { scene: { nsfw: NSFW_ON } }, (d) => chatWithResults(d, 'A', [{ id: 'p', prompt: CANARY, fields: judged('flagged') }]))
    const wrapper = await blurredWith(tab.root, 'tile', 'p', 'mgnb.overlay.flagged')
    const tile = tileOf(tab.root, 'p')
    expect(tile).toHaveAccessibleName(hiddenName('image', 'mgnb.overlay.flagged'))
    expectNothingExposesCanary(tile)
    await reveal(wrapper)
    await waitFor(() => expect(tileOf(tab.root, 'p')).toHaveAccessibleName(new RegExp(CANARY)))
  })
})

describe('before the page knows the setting', () => {
  it('SF-8 MGNB-C-103 until the media status arrives a flagged result shows no pixels and no overlay, a safe one shows normally, and the flagged one is blurred once it arrives', async () => {
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    const { tab } = await openGalleryApp(CHAT, { scene: { nsfw: NSFW_ON } }, (d) => {
      chatWithResults(d, 'A', [
        { id: 'f', fields: judged('flagged') },
        { id: 's', fields: judged('safe') },
      ])
      holdStatus(held)
    })
    const flagged = await findSurface(tab.root, 'card', 'f')
    expect(within(flagged).queryAllByRole('img', { hidden: true }).filter((image) => image.getAttribute('src'))).toEqual([])
    expect(inSurface(flagged, 'mgnb.overlay.label')).toBeNull()
    expect(inSurface(flagged, 'mgnb.action.reveal')).toBeNull()
    const safe = await findSurface(tab.root, 'card', 's')
    await waitFor(() => expect(safe.querySelector('img[src]')).not.toBeNull(), { timeout: NEW_ELEMENT_MS })
    expectUnblurred(safe)
    await act(async () => {
      release()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    await waitFor(() => expectBlurred(surfaceOf(tab.root, 'card', 'f') as HTMLElement, 'mgnb.overlay.flagged'), { timeout: 2_000 })
  })
})

/** Holds the media status read and the event stream (which opens with the status snapshot) until `held` resolves.
 *  The requests reach the daemon at once, so they are recorded; only their answers wait. */
function holdStatus(held: Promise<void>): void {
  const inner = globalThis.fetch
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://localhost:3000').pathname
      const answer = inner(input, init)
      if (path === '/api/v1/media-generation/status' || path === '/api/v1/events' || path === '/api/v1/status') await held
      return answer
    }),
  )
}
