// On a forwarding device the gallery lists its own items from kept records, names the media host in its storage
// figure, says on every tile, in the viewer, on download and in the figure when the host cannot be reached, shows
// thumbnails again when it returns, and deletes offline at once (checks.md flow:mggl-phone-gallery-offline,
// flow:mggl-phone-delete-offline). Runs the real app as the forwarding device's web UI over the gallery daemon
// booted as a forwarding device whose media host is "studio-pc"; cutting the link is the proxy cut, reported on the
// event channel as `mgen.availability` (plan section 2, useThumbnail, storage-figure.ts, GalleryViewer; section 9,
// the parent's link state).
import { closeGalleryApp, findIn, gridShows, openGalleryApp, placePageMarker, textOf, tileOf } from '../../test/mggl-app'
import { fireEvent, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GalleryDaemon } from '../../test/mggl-gallery-daemon'
import { galleryText, localeCount, localeSize, normalisedText } from '../../test/mggl-spec'
import { seedInOrder, T0 } from '../../test/mggl-scenes'

vi.setConfig({ testTimeout: 40_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

const MACHINE = 'studio-pc'
const unreachable = galleryText('mgen.media.host_unreachable', { machine: MACHINE })

/** The phone's chat P with image p1 and video p2, both forwarded to the media host, whose summary for the link is
 *  2 items of 3 MB. */
function seedPhone(d: GalleryDaemon): void {
  d.addChat('P', 'Phone chat', T0)
  seedInOrder(d, [
    { id: 'p1', chat: 'P', fields: { prompt: 'phone heron', bytes: 1_000_000 } },
    { id: 'p2', chat: 'P', type: 'video', fields: { prompt: 'phone otter', bytes: 2_000_000, mode: 'text_to_video' } },
  ])
  d.setSummary({ total: { count: 2, bytes: 3_000_000 }, image: { count: 1, bytes: 1_000_000 }, video: { count: 1, bytes: 2_000_000 } })
}

const phone = { forwarding: { machine: MACHINE } }

describe('the forwarding device\'s gallery', () => {
  it('MGGL-C-050.6 the storage figure names the media host with the host\'s summary for the link', async () => {
    const { tab } = await openGalleryApp('/workspace/media', phone, seedPhone)
    await gridShows(tab.root, ['p2', 'p1'])
    await waitFor(async () =>
      expect(await textOf(tab.root, 'mggl.storage')).toBe(galleryText('mggl.storage_remote', { size: localeSize(3_000_000), machine: MACHINE, count: localeCount(2) })),
    )
  })

  it('MGGL-C-050.2 MGGL-C-050.7 with the media host offline each tile and the storage figure show that the host cannot be reached, with no size', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', phone, seedPhone)
    await gridShows(tab.root, ['p2', 'p1'])
    await daemon.cutLink()
    for (const id of ['p1', 'p2']) {
      await waitFor(() => expect(normalisedText(within(tileOf(tab.root, id)).getByTestId('mggl.tile.unavailable'))).toBe(unreachable))
    }
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.storage')).toBe(unreachable))
    expect(await textOf(tab.root, 'mggl.storage')).not.toContain(localeSize(3_000_000))
  })

  it('MGGL-C-050.3 MGGL-C-050.4 with the media host offline filters work, the viewer shows prompt, mode and created time without the file, and download is refused', async () => {
    const { tab, daemon, savedLinks } = await openGalleryApp('/workspace/media', phone, seedPhone)
    await gridShows(tab.root, ['p2', 'p1'])
    await daemon.cutLink()
    fireEvent.click(await findIn(tab.root, 'mggl.filter.type.videos'))
    await gridShows(tab.root, ['p2'])
    fireEvent.click(tileOf(tab.root, 'p2'))
    const viewer = await findIn(tab.root, 'mggl.viewer')
    expect(normalisedText(within(viewer).getByTestId('mggl.viewer.prompt'))).toContain('phone otter')
    expect(normalisedText(within(viewer).getByTestId('mggl.viewer.mode'))).toContain(galleryText('mggl.mode.text_to_video'))
    expect(normalisedText(within(viewer).getByTestId('mggl.viewer.created'))).toContain('2026')
    expect(normalisedText(await findIn(viewer, 'mggl.viewer.unreachable'))).toContain(unreachable)
    fireEvent.click(within(viewer).getByTestId('mggl.viewer.download'))
    await waitFor(() => expect(normalisedText(within(viewer).getByTestId('mggl.viewer.error'))).toContain(unreachable))
    expect(savedLinks).toHaveLength(0)
  })

  it('MGGL-C-050.5 when the media host is reachable again the open gallery shows thumbnails without a reload', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', phone, seedPhone)
    await gridShows(tab.root, ['p2', 'p1'])
    await daemon.cutLink()
    await waitFor(() => within(tileOf(tab.root, 'p1')).getByTestId('mggl.tile.unavailable'))
    const marker = placePageMarker()
    await daemon.restoreLink()
    for (const id of ['p1', 'p2']) {
      await waitFor(
        () => {
          expect(within(tileOf(tab.root, id)).queryByTestId('mggl.tile.unavailable')).toBeNull()
          expect(within(tileOf(tab.root, id)).getByTestId('mggl.tile.thumb').getAttribute('src') ?? '').toMatch(/^blob:/)
        },
        { timeout: 15_000 },
      )
    }
    expect(marker.isConnected).toBe(true)
  })

  it('MGGL-C-051.1 deleting an item with the media host offline removes it from the gallery at once', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', phone, seedPhone)
    await gridShows(tab.root, ['p2', 'p1'])
    await daemon.cutLink()
    fireEvent.click(tileOf(tab.root, 'p1'))
    const viewer = await findIn(tab.root, 'mggl.viewer')
    fireEvent.click(within(viewer).getByTestId('mggl.viewer.delete'))
    const dialog = await findIn(tab.root, 'mggl.delete.dialog')
    fireEvent.click(within(dialog).getByTestId('mggl.delete.confirm'))
    await gridShows(tab.root, ['p2'])
    expect(daemon.galleryRequestsTo('DELETE', /^\/api\/v1\/media\/p1$/)).toHaveLength(1)
  })
})
