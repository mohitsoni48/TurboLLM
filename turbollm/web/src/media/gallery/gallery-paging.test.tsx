// The gallery loads one page of records at a time as the end nears and asks for thumbnails only near the visible
// area, and a scroll to the end lists every item exactly once while items arrive and leave (checks.md
// flow:mggl-paging-prefetch, flow:mggl-scroll-stable). Runs the real app at `/workspace/media` over the gallery daemon
// with the stand-in layout of mggl-app.tsx (a 1280 by 800 grid, six tiles per 200 px row), so the window of
// `value:mggl.prefetch_screens` is a count of rows (plan section 2, useGalleryItems, thumbnail-window.ts,
// useThumbnail, gallery-list.ts).
import { closeGalleryApp, findIn, GRID_COLUMNS, gridShows, openGalleryApp, ROW_HEIGHT, scrollGridTo, scrollGridToEnd, tileIds, VIEWPORT } from '../../test/mggl-app'
import { waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GalleryDaemon } from '../../test/mggl-gallery-daemon'
import { MGGL_VALUES } from '../../test/mggl-spec'
import { newestFirst, seedBulk, seedChatsAB, T0 } from '../../test/mggl-scenes'

vi.setConfig({ testTimeout: 180_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

const listRequests = (d: GalleryDaemon) => d.galleryRequestsTo('GET', /\/gallery\/items$/)
const thumbnailIds = (d: GalleryDaemon) => d.galleryRequestsTo('GET', /^\/api\/v1\/media\/[^/]+\/thumbnail$/).map((r) => r.path.split('/')[4])
const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** The IDs of the tiles whose rows lie within the prefetch window around a viewport scrolled to `scrollTop`: a row
 *  only touching the window's edge is outside (vector mggl_thumbnail_window/tw-003). */
function windowIds(ids: string[], scrollTop: number): string[] {
  const reach = MGGL_VALUES.prefetchScreens * VIEWPORT.height
  const top = scrollTop - reach
  const bottom = scrollTop + VIEWPORT.height + reach
  return ids.filter((_, index) => {
    const rowTop = Math.floor(index / GRID_COLUMNS) * ROW_HEIGHT
    return rowTop + ROW_HEIGHT > top && rowTop < bottom
  })
}

describe('paging and the thumbnail window', () => {
  it('MGGL-C-003.1 opening the gallery with 2000 items fetches one page of value:mggl.page_size records and thumbnails only within value:mggl.prefetch_screens', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedBulk(d, 2000)
    })
    await findIn(tab.root, 'mggl.tile')
    await settle(2000)
    expect(listRequests(daemon)).toHaveLength(1)
    expect(Number(listRequests(daemon)[0].query.get('limit'))).toBe(MGGL_VALUES.pageSize)
    const shown = tileIds(tab.root)
    expect(shown).toHaveLength(MGGL_VALUES.pageSize)
    const opening = windowIds(shown, 0)
    expect(opening.length).toBeLessThan(shown.length)
    await waitFor(() => expect(new Set(thumbnailIds(daemon))).toEqual(new Set(opening)))
    expect(thumbnailIds(daemon)).toHaveLength(opening.length)

    await scrollGridTo(tab.root, VIEWPORT.height / 2)
    await settle(2000)
    const widened = windowIds(tileIds(tab.root), VIEWPORT.height / 2)
    expect(new Set(thumbnailIds(daemon))).toEqual(new Set([...opening, ...widened]))
    expect(daemon.galleryRequestsTo('GET', /^\/api\/v1\/media\/[^/]+\/file$/)).toHaveLength(0)
  })

  it('MGGL-C-003.1 boundary: with exactly value:mggl.page_size items one page is fetched, also at the end of the list', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedBulk(d, MGGL_VALUES.pageSize)
    })
    await findIn(tab.root, 'mggl.tile')
    await scrollGridToEnd(tab.root)
    expect(listRequests(daemon)).toHaveLength(1)
    expect(tileIds(tab.root)).toHaveLength(MGGL_VALUES.pageSize)
  })

  it('MGGL-C-003.1 boundary: with one item more than a page the second page is fetched only as the end nears', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedBulk(d, MGGL_VALUES.pageSize + 1)
    })
    await findIn(tab.root, 'mggl.tile')
    await settle(1500)
    expect(listRequests(daemon)).toHaveLength(1)
    await scrollGridToEnd(tab.root)
    await waitFor(() => expect(tileIds(tab.root)).toHaveLength(MGGL_VALUES.pageSize + 1))
    expect(listRequests(daemon)).toHaveLength(2)
    expect(listRequests(daemon)[1].query.get('cursor')).toBeTruthy()
  })
})

describe('a stable scroll while items arrive and leave', () => {
  it('MGGL-C-003.2 scrolling to the end of 2000 items shows each item exactly once, with a new item made and two deleted during the scroll', async () => {
    let all: string[] = []
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      all = newestFirst(seedBulk(d, 2000))
      d.holdListAnswersAfter(3)
    })
    await findIn(tab.root, 'mggl.tile')
    await scrollGridToEnd(tab.root)
    expect(tileIds(tab.root)).toHaveLength(3 * MGGL_VALUES.pageSize)
    const tenthOldest = 'm0010'
    const secondNewest = all[1]
    await daemon.add({ id: 'late', type: 'image', createdAt: T0 + 10_000_000, refs: [{ chatId: 'A', messageId: 'A-m4' }] })
    await daemon.deleteElsewhere(tenthOldest)
    await daemon.deleteElsewhere(secondNewest)
    await daemon.releaseListAnswers()
    await scrollGridToEnd(tab.root)
    const expected = ['late', ...all.filter((id) => id !== tenthOldest && id !== secondNewest)]
    await gridShows(tab.root, expected, 30_000)
    expect(new Set(tileIds(tab.root)).size).toBe(expected.length)
    // Every page is rendered into jsdom, about three minutes on a 4-core machine and more on a CI runner.
  }, 600_000)
})
