// The gallery lists every item newest first with its marks and origin, shows thumbnails from the thumbnail route only,
// never a full file or a playing video, says when a thumbnail cannot be made, and shows nothing to a credential
// without `media:generate` (checks.md flow:mggl-list-order-and-origins, flow:mggl-tile-marks,
// flow:mggl-grid-no-full-files, flow:mggl-thumbnail-unavailable, contract:mggl-permission-denied). Runs the real app
// at `/workspace/media` over the gallery daemon (plan section 2, MediaGalleryScreen, GalleryGrid, GalleryTile,
// useThumbnail; section 5, gallery listing and thumbnail routes).
import { closeGalleryApp, findIn, gridShows, openGalleryApp, scrollGridTo, scrollGridToEnd, tileIds, tileOf } from '../../test/mggl-app'
import { fireEvent, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { galleryText, normalisedText } from '../../test/mggl-spec'
import { seedBulk, seedChatsAB, seedInOrder } from '../../test/mggl-scenes'

vi.setConfig({ testTimeout: 30_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

/** Whether `element` shows `word` as text, accessible label or title. */
function shows(element: Element, word: string): boolean {
  const perceivable = [element.textContent ?? '', element.getAttribute('aria-label') ?? '', element.getAttribute('title') ?? '']
  for (const inner of element.querySelectorAll('[aria-label], [title]')) perceivable.push(inner.getAttribute('aria-label') ?? '', inner.getAttribute('title') ?? '')
  return perceivable.some((text) => text.toLowerCase().includes(word.toLowerCase()))
}

describe('the gallery lists every item newest first', () => {
  it('MGGL-C-001.3 with no media items the gallery shows the empty text and no tiles', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, seedChatsAB)
    const empty = await findIn(tab.root, 'mggl.empty')
    expect(normalisedText(empty)).toBe(galleryText('mggl.empty'))
    expect(within(tab.root).queryAllByTestId('mggl.tile')).toHaveLength(0)
  })

  it('MGGL-C-001.1 with items from chat A and then chat B, chat B\'s items come before chat A\'s, newest first, each once', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedInOrder(d, [
        { id: 'a1', chat: 'A' },
        { id: 'a2', type: 'video', chat: 'A' },
        { id: 'b1', chat: 'B' },
        { id: 'b2', type: 'video', chat: 'B' },
        { id: 'p1', api: true },
        { id: 'f1', forwardedFrom: 'Pixel 8' },
      ])
    })
    await gridShows(tab.root, ['f1', 'p1', 'b2', 'b1', 'a2', 'a1'])
    expect(new Set(tileIds(tab.root)).size).toBe(tileIds(tab.root).length)
  })

  it('MGGL-C-001.1 boundary: two items stored in the same second keep media ID order', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      d.seed({ id: 'x1', createdAt: 5_000, refs: [{ chatId: 'A', messageId: 'A-m2' }] })
      d.seed({ id: 'x2', createdAt: 5_000, refs: [{ chatId: 'A', messageId: 'A-m4' }] })
    })
    await gridShows(tab.root, ['x2', 'x1'])
  })

  it('MGGL-C-001.4 an API item shows the API origin, a forwarded item names its device, and a chat item shows no origin label', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedInOrder(d, [{ id: 'b1', chat: 'B' }, { id: 'p1', api: true }, { id: 'f1', forwardedFrom: 'Pixel 8' }])
    })
    await gridShows(tab.root, ['f1', 'p1', 'b1'])
    expect(normalisedText(within(tileOf(tab.root, 'p1')).getByTestId('mggl.tile.origin'))).toBe(galleryText('mggl.origin.api'))
    expect(normalisedText(within(tileOf(tab.root, 'f1')).getByTestId('mggl.tile.origin'))).toBe(galleryText('mggl.origin.forwarded', { device: 'Pixel 8' }))
    expect(within(tileOf(tab.root, 'b1')).queryByTestId('mggl.tile.origin')).toBeNull()
  })
})

describe('tile marks', () => {
  it('MGGL-C-001.2 a video tile shows its duration and a video mark; an image tile shows an image mark and no duration', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedInOrder(d, [
        { id: 'i1', type: 'image', chat: 'A' },
        { id: 'v1', type: 'video', chat: 'A', fields: { durationS: 4 } },
      ])
    })
    await gridShows(tab.root, ['v1', 'i1'])
    const video = tileOf(tab.root, 'v1')
    const image = tileOf(tab.root, 'i1')
    expect(shows(within(video).getByTestId('mggl.tile.type_mark'), galleryText('mggl.type.video'))).toBe(true)
    expect(normalisedText(within(video).getByTestId('mggl.tile.duration'))).toBe(galleryText('mggl.tile.duration', { seconds: 4 }))
    expect(shows(within(image).getByTestId('mggl.tile.type_mark'), galleryText('mggl.type.image'))).toBe(true)
    expect(shows(within(image).getByTestId('mggl.tile.type_mark'), galleryText('mggl.type.video'))).toBe(false)
    expect(within(image).queryByTestId('mggl.tile.duration')).toBeNull()
    await waitFor(() => {
      for (const id of ['v1', 'i1']) {
        expect(daemon.galleryRequestsTo('GET', new RegExp(`^/api/v1/media/${id}/thumbnail$`)), `thumbnail of ${id}`).toHaveLength(1)
        expect(within(tileOf(tab.root, id)).getByTestId('mggl.tile.thumb').getAttribute('src') ?? '').toMatch(/^blob:/)
      }
    })
    expect(daemon.galleryRequestsTo('GET', /^\/api\/v1\/media\/[^/]+\/file$/)).toHaveLength(0)
  })
})

describe('the grid never fetches a full file or plays a video', () => {
  it('MGGL-C-003.3 scrolling 200 items, 40 of them videos, makes no full file or address request and plays no video; opening one makes one view address request', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      const items = seedBulk(d, 200)
      let videos = 0
      for (const item of items) {
        item.type = videos < 40 && item.type === 'video' ? 'video' : 'image'
        if (item.type === 'video') videos++
        item.durationS = item.type === 'video' ? 4 : null
      }
    })
    await findIn(tab.root, 'mggl.tile')
    const plays = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    await scrollGridToEnd(tab.root)
    await scrollGridTo(tab.root, 0)
    const firstVideo = tab.root.querySelector<HTMLElement>('[data-testid="mggl.tile"]:has([data-testid="mggl.tile.duration"])')
    expect(firstVideo, 'a video tile').not.toBeNull()
    fireEvent.mouseEnter(firstVideo as HTMLElement)
    fireEvent.pointerEnter(firstVideo as HTMLElement)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(tileIds(tab.root)).toHaveLength(200)
    expect(daemon.galleryRequestsTo('GET', /^\/api\/v1\/media\/[^/]+(\/file)?$/).filter((r) => !r.path.endsWith('/summary'))).toHaveLength(0)
    expect(daemon.galleryRequestsTo('POST', /^\/api\/v1\/media\/[^/]+\/address$/)).toHaveLength(0)
    expect(daemon.galleryRequestsTo('GET', /^\/api\/v1\/media-transfer\//)).toHaveLength(0)
    const grid = within(tab.root).getByTestId('mggl.grid')
    for (const video of grid.querySelectorAll('video')) expect(video.autoplay || !video.paused).toBe(false)
    expect(plays).not.toHaveBeenCalled()

    fireEvent.click(firstVideo as HTMLElement)
    await findIn(tab.root, 'mggl.viewer')
    await waitFor(() => expect(daemon.galleryRequestsTo('POST', /^\/api\/v1\/media\/[^/]+\/address$/).filter((r) => (r.body as { purpose?: string } | null)?.purpose === 'view')).toHaveLength(1))
  })
})

describe('a thumbnail that cannot be made', () => {
  it('MGGL-C-004.4 an item whose file cannot be decoded shows the preview unavailable text and still opens in the viewer', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedInOrder(d, [{ id: 'ok1', chat: 'A' }, { id: 'bad1', chat: 'A', fields: { thumbnail: 'unavailable', prompt: 'undecodable heron' } }])
    })
    await gridShows(tab.root, ['bad1', 'ok1'])
    const unavailable = await waitFor(() => within(tileOf(tab.root, 'bad1')).getByTestId('mggl.tile.unavailable'))
    expect(normalisedText(unavailable)).toBe(galleryText('mggl.thumb_unavailable'))
    expect(within(tileOf(tab.root, 'ok1')).queryByTestId('mggl.tile.unavailable')).toBeNull()
    fireEvent.click(tileOf(tab.root, 'bad1'))
    const viewer = await findIn(tab.root, 'mggl.viewer')
    expect(normalisedText(within(viewer).getByTestId('mggl.viewer.prompt'))).toContain('undecodable heron')
  })
})

describe('access without media:generate', () => {
  it('MGGL-C-010.1 a remote browser whose credential lacks media:generate sees the permission refusal and no tiles', async () => {
    const { tab } = await openGalleryApp('/workspace/media', { credential: 'remote_without_media', browser: 'remote' }, (d) => {
      seedChatsAB(d)
      seedInOrder(d, [{ id: 'a1', chat: 'A' }])
    })
    const gallery = await findIn(tab.root, 'mggl.screen')
    await waitFor(() => expect(normalisedText(gallery)).toContain(galleryText('mgen.error.permission_denied', { capability: 'media:generate' })))
    expect(within(tab.root).queryAllByTestId('mggl.tile')).toHaveLength(0)
  })
})
