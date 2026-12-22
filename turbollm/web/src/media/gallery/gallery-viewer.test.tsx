// The viewer shows an item in full with what made it, plays a video only when asked, moves through the filtered
// list, shows the metadata notice, and downloads through a short-lived address handed to the browser's download
// manager, never through page memory (checks.md flow:mggl-viewer-details, flow:mggl-viewer-video-controls,
// flow:mggl-viewer-next-in-filter, flow:mggl-open-in-chat (MGGL-C-007.2), flow:mggl-metadata-notice,
// contract:mggl-download-bytes, flow:mggl-download-deleted, flow:mggl-web-remote-download,
// measure:mggl-web-download-page-memory's mechanism). Runs the real app over the gallery daemon (plan section 2,
// GalleryViewer, TileMenu; section 5, the address route, SF-4, SF-5).
import { closeGalleryApp, findIn, gridShows, openGalleryApp, tileOf } from '../../test/mggl-app'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GalleryDaemon } from '../../test/mggl-gallery-daemon'
import { galleryText, localeSize, normalisedText } from '../../test/mggl-spec'
import { seedChatsAB, seedInOrder } from '../../test/mggl-scenes'

vi.setConfig({ testTimeout: 30_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

const pageTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone
const addressRequests = (d: GalleryDaemon, purpose: string) =>
  d.galleryRequestsTo('POST', /^\/api\/v1\/media\/[^/]+\/address$/).filter((r) => (r.body as { purpose?: string } | null)?.purpose === purpose)

async function openViewer(root: HTMLElement, mediaId: string): Promise<HTMLElement> {
  await waitFor(() => tileOf(root, mediaId))
  fireEvent.click(tileOf(root, mediaId))
  return findIn(root, 'mggl.viewer')
}

/** The element a viewer field shows its value in, as text. */
const field = (viewer: HTMLElement, name: string) => normalisedText(within(viewer).getByTestId(`mggl.viewer.${name}`))

describe('the viewer shows what made the item', () => {
  it('MGGL-C-006.1 MGGL-C-021.1 the viewer shows mode, prompt, seed, steps, workflow, created time, file size and chat as recorded, with its actions and the metadata notice', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedInOrder(d, [
        { id: 'other', chat: 'A', fields: { prompt: 'a grey owl', resolved: { seed: 7, steps: 30, negative_prompt: '' } } },
        {
          id: 'fox',
          chat: 'B',
          fields: {
            prompt: 'a red fox in snow',
            bytes: 2_345_678,
            resolved: { seed: 42, steps: 20, negative_prompt: 'blurry', width: 1024, height: 768 },
            workflow: { name: 'flux-dev-turbo', version: '3b' },
          },
        },
      ])
    })
    const viewer = await openViewer(tab.root, 'fox')
    expect(field(viewer, 'mode')).toContain(galleryText('mggl.mode.text_to_image'))
    expect(field(viewer, 'prompt')).toContain('a red fox in snow')
    expect(field(viewer, 'negative_prompt')).toContain('blurry')
    expect(field(viewer, 'seed')).toContain('42')
    expect(field(viewer, 'steps')).toContain('20')
    expect(field(viewer, 'workflow')).toContain('flux-dev-turbo')
    expect(field(viewer, 'workflow')).toContain('3b')
    expect(field(viewer, 'created')).toContain('2026')
    expect(field(viewer, 'file_size')).toContain(localeSize(2_345_678))
    expect(field(viewer, 'origin')).toContain('Trip ideas')
    for (const id of ['mggl.viewer.download', 'mggl.viewer.open_in_chat', 'mggl.viewer.delete']) expect(within(viewer).getByTestId(id)).toBeInTheDocument()
    expect(field(viewer, 'metadata_notice')).toBe(galleryText('mggl.metadata_notice'))

    fireEvent.click(within(viewer).getByTestId('mggl.viewer.close'))
    const second = await openViewer(tab.root, 'other')
    expect(field(second, 'seed')).toContain('7')
    expect(field(second, 'seed')).not.toContain('42')
  })
})

describe('a video in the viewer', () => {
  it('MGGL-C-006.2 stays paused until played, is served from a view address, and offers play, pause, seek and volume', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedInOrder(d, [{ id: 'v1', type: 'video', chat: 'A', fields: { durationS: 4 } }])
    })
    const viewer = await openViewer(tab.root, 'v1')
    const media = within(viewer).getByTestId('mggl.viewer.media')
    const video = (media instanceof HTMLVideoElement ? media : media.querySelector('video')) as HTMLVideoElement
    expect(video, 'a video element in mggl.viewer.media').not.toBeNull()
    const state = { time: 0, volume: 1 }
    Object.defineProperty(video, 'currentTime', { configurable: true, get: () => state.time, set: (v: number) => void (state.time = v) })
    Object.defineProperty(video, 'volume', { configurable: true, get: () => state.volume, set: (v: number) => void (state.volume = v) })
    await waitFor(() => expect(video.getAttribute('src') ?? '').toMatch(/^\/api\/v1\/media-transfer\//))
    expect(addressRequests(daemon, 'view')).toHaveLength(1)
    expect(video.autoplay).toBe(false)
    expect(play).not.toHaveBeenCalled()
    expect(daemon.galleryRequestsTo('GET', /^\/api\/v1\/media\/v1\/file$/)).toHaveLength(0)

    fireEvent.click(within(viewer).getByTestId('mggl.viewer.play'))
    expect(play).toHaveBeenCalledTimes(1)
    fireEvent.click(within(viewer).getByTestId('mggl.viewer.pause'))
    expect(pause).toHaveBeenCalled()
    const seek = within(viewer).getByTestId('mggl.viewer.seek')
    fireEvent.change(seek, { target: { value: '3' } })
    fireEvent.input(seek, { target: { value: '3' } })
    expect(state.time).toBe(3)
    const volume = within(viewer).getByTestId('mggl.viewer.volume')
    fireEvent.change(volume, { target: { value: '0.5' } })
    fireEvent.input(volume, { target: { value: '0.5' } })
    expect(state.volume).toBe(0.5)
  })
})

describe('previous and next follow the filter', () => {
  it('MGGL-C-006.3 with a videos filter next moves to the next video in list order and skips images; the ends do nothing', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedInOrder(d, ['v1', 'i1', 'v2', 'i2', 'v3'].map((id) => ({ id, type: id.startsWith('v') ? ('video' as const) : ('image' as const), chat: 'A', fields: { prompt: `prompt ${id}` } })))
    })
    await gridShows(tab.root, ['v3', 'i2', 'v2', 'i1', 'v1'])
    fireEvent.click(await findIn(tab.root, 'mggl.filter.type.videos'))
    await gridShows(tab.root, ['v3', 'v2', 'v1'])
    const viewer = await openViewer(tab.root, 'v3')
    const shown = () => field(viewer, 'prompt')
    const press = (id: string) => {
      const control = within(viewer).getByTestId(id)
      if (!(control as HTMLButtonElement).disabled) fireEvent.click(control)
    }
    expect(shown()).toContain('prompt v3')
    press('mggl.viewer.previous')
    expect(shown()).toContain('prompt v3')
    press('mggl.viewer.next')
    await waitFor(() => expect(shown()).toContain('prompt v2'))
    press('mggl.viewer.next')
    await waitFor(() => expect(shown()).toContain('prompt v1'))
    press('mggl.viewer.next')
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(shown()).toContain('prompt v1')
    press('mggl.viewer.previous')
    await waitFor(() => expect(shown()).toContain('prompt v2'))
  })
})

describe('items without a chat', () => {
  it('MGGL-C-007.2 an item made through the API offers no open in chat, in the viewer or its tile menu', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedInOrder(d, [{ id: 'b1', chat: 'B' }, { id: 'p1', api: true }])
    })
    await gridShows(tab.root, ['p1', 'b1'])
    await userEvent.setup().click(within(tileOf(tab.root, 'p1')).getByTestId('mggl.tile.menu'))
    await findIn(tab.root, 'mggl.tile.menu.download')
    expect(screen.queryByText(galleryText('mggl.action.open_in_chat'))).toBeNull()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    const viewer = await openViewer(tab.root, 'p1')
    expect(within(viewer).queryByTestId('mggl.viewer.open_in_chat')).toBeNull()
    fireEvent.click(within(viewer).getByTestId('mggl.viewer.close'))
    const chatItem = await openViewer(tab.root, 'b1')
    expect(within(chatItem).getByTestId('mggl.viewer.open_in_chat')).toBeInTheDocument()
  })
})

describe('downloads go to the browser\'s download manager', () => {
  it('MGGL-C-020.1 MGGL-C-020.3 MGGL-W-002.2 the viewer\'s download asks for a download address with the page\'s time zone and hands it to the browser, never reading the file into the page', async () => {
    const { tab, daemon, savedLinks } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedInOrder(d, [{ id: 'img1', chat: 'B' }, { id: 'vid1', type: 'video', chat: 'B' }])
    })
    for (const id of ['img1', 'vid1']) {
      const viewer = await openViewer(tab.root, id)
      const objectUrls = vi.mocked(URL.createObjectURL).mock.calls.length
      fireEvent.click(within(viewer).getByTestId('mggl.viewer.download'))
      await waitFor(() => expect(addressRequests(daemon, 'download').filter((r) => r.path.includes(`/${id}/`))).toHaveLength(1))
      const request = addressRequests(daemon, 'download').find((r) => r.path.includes(`/${id}/`))
      expect((request?.body as { tz?: string } | undefined)?.tz).toBe(pageTimeZone())
      await waitFor(() => expect(savedLinks.at(-1)?.href ?? '').toMatch(/^\/api\/v1\/media-transfer\/tok-/))
      expect(savedLinks.at(-1)?.download).not.toBeNull()
      expect(vi.mocked(URL.createObjectURL).mock.calls.length).toBe(objectUrls)
      fireEvent.click(within(viewer).getByTestId('mggl.viewer.close'))
    }
    expect(daemon.galleryRequestsTo('GET', /^\/api\/v1\/media-transfer\//)).toHaveLength(0)
    expect(daemon.galleryRequestsTo('GET', /^\/api\/v1\/media\/[^/]+\/file$/)).toHaveLength(0)
  })

  it('MGGL-C-020.1 the tile menu\'s download gives the same address flow', async () => {
    const { tab, daemon, savedLinks } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedInOrder(d, [{ id: 'img1', chat: 'B' }])
    })
    await gridShows(tab.root, ['img1'])
    await userEvent.setup().click(within(tileOf(tab.root, 'img1')).getByTestId('mggl.tile.menu'))
    await userEvent.setup().click(await findIn(tab.root, 'mggl.tile.menu.download'))
    await waitFor(() => expect(addressRequests(daemon, 'download')).toHaveLength(1))
    await waitFor(() => expect(savedLinks.at(-1)?.href ?? '').toMatch(/^\/api\/v1\/media-transfer\/tok-/))
    expect(daemon.galleryRequestsTo('GET', /^\/api\/v1\/media-transfer\//)).toHaveLength(0)
  })

  it('MGGL-W-002.1 a remote browser downloads through the address too, so the file is saved on its own device', async () => {
    const { tab, daemon, savedLinks } = await openGalleryApp('/workspace/media', { browser: 'remote', credential: 'remote_with_media' }, (d) => {
      seedChatsAB(d)
      seedInOrder(d, [{ id: 'img1', chat: 'B' }])
    })
    const viewer = await openViewer(tab.root, 'img1')
    fireEvent.click(within(viewer).getByTestId('mggl.viewer.download'))
    await waitFor(() => expect(savedLinks.at(-1)?.href ?? '').toMatch(/^\/api\/v1\/media-transfer\/tok-/))
    expect(addressRequests(daemon, 'download')).toHaveLength(1)
    expect(daemon.galleryRequestsTo('GET', /^\/api\/v1\/media-transfer\//)).toHaveLength(0)
  })

  it('MGGL-C-020.4 downloading an item deleted after the viewer opened shows the deleted text in the viewer\'s error and saves nothing', async () => {
    const { tab, daemon, savedLinks } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedInOrder(d, [{ id: 'b1', chat: 'B' }])
    })
    const viewer = await openViewer(tab.root, 'b1')
    const silentlyDeleted = daemon.items.get('b1')
    if (silentlyDeleted) silentlyDeleted.deleted = true
    fireEvent.click(within(viewer).getByTestId('mggl.viewer.download'))
    const error = await findIn(viewer, 'mggl.viewer.error')
    expect(normalisedText(error)).toContain(galleryText('mgen.media.deleted'))
    expect(savedLinks).toHaveLength(0)
  })
})
