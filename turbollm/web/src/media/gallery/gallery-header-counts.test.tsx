// The item count is shown once (checks.md flow:mggl-header-count-once, MGGL-C-063.1 to .4; vector
// mggl_header_counts): unfiltered only the storage figure counts the items, a filter adds its result count, clearing it
// removes the result count while a screen reader still hears the new count once, and a selection shows
// `mggl.selected_count`, not an item count. Also the owner's fix-now bug SB-1 (seam plan, Suspected bugs): an
// announcement equal to the one before it is still announced. Runs the real app over the gallery daemon (plan
// section 2: header-counts.ts, GalleryHeader, use-gallery-announcer.ts).
import { closeGalleryApp, findIn, gridShows, openGalleryApp, textOf, tileOf } from '../../test/mggl-app'
import { fireEvent, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { recordAnnouncements } from '../../test/mgen-a11y'
import type { GalleryDaemon } from '../../test/mggl-gallery-daemon'
import { galleryText, localeCount, localeSize, normalisedText } from '../../test/mggl-spec'
import { seedChatsAB, seedInOrder } from '../../test/mggl-scenes'

vi.setConfig({ testTimeout: 40_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

const SETTLE_MS = 1000
const ITEM_COUNT = /\b\d[\d,]* items?\b/g

/** Every text on the gallery screen that gives a number of items. */
function itemCountsOn(root: HTMLElement): string[] {
  const screenElement = root.querySelector('[data-testid="mggl.screen"]')
  if (!screenElement) throw new Error('no mggl.screen')
  return separatedText(screenElement).match(ITEM_COUNT) ?? []
}

/**
 * The screen's text with its text nodes kept apart by a space, as they read on screen, so a count followed directly
 * by the next element's text ("1 item" then "Type") is not read as one word.
 */
function separatedText(element: Element): string {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  const pieces: string[] = []
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) pieces.push(node.textContent ?? '')
  return pieces.join(' ').replace(/\s+/g, ' ').trim()
}

/** `mggl.result_count` is not on screen: absent, or present with no text. */
function resultCountShown(root: HTMLElement): boolean {
  const element = root.querySelector('[data-testid="mggl.result_count"]')
  return element !== null && normalisedText(element) !== ''
}

function seedThree(d: GalleryDaemon): void {
  seedChatsAB(d)
  seedInOrder(d, [
    { id: 'a1', chat: 'A', fields: { bytes: 1_000_000 } },
    { id: 'a2', chat: 'A', fields: { bytes: 1_000_000 } },
    { id: 'a3', chat: 'A', type: 'video', fields: { bytes: 1_000_000 } },
  ])
}

describe('flow:mggl-header-count-once', () => {
  it('MGGL-C-063.1 with one item and no filter the count is on screen once, in the storage figure, with no result count', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedInOrder(d, [{ id: 'a1', chat: 'A', fields: { bytes: 1_000_000 } }])
    })
    await gridShows(tab.root, ['a1'])
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.storage')).toBe(galleryText('mggl.storage', { size: localeSize(1_000_000), count: localeCount(1) })))
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS))
    expect(resultCountShown(tab.root)).toBe(false)
    expect(itemCountsOn(tab.root)).toEqual(['1 item'])
  })

  it('MGGL-C-063.2 filtering three items to their two images shows a result count of 2 while the storage figure still counts 3', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, seedThree)
    await gridShows(tab.root, ['a3', 'a2', 'a1'])
    fireEvent.click(await findIn(tab.root, 'mggl.filter.type.images'))
    await gridShows(tab.root, ['a2', 'a1'])
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.result_count')).toBe(galleryText('mggl.result_count', { count: localeCount(2) })))
    expect(await textOf(tab.root, 'mggl.storage')).toBe(galleryText('mggl.storage', { size: localeSize(3_000_000), count: localeCount(3) }))
  })

  it('MGGL-C-063.3 clearing the filters removes the result count, and the new count is announced once', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, seedThree)
    await gridShows(tab.root, ['a3', 'a2', 'a1'])
    fireEvent.click(await findIn(tab.root, 'mggl.filter.type.images'))
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.result_count')).toBe(galleryText('mggl.result_count', { count: localeCount(2) })))
    const log = recordAnnouncements()
    fireEvent.click(await findIn(tab.root, 'mggl.filter.type.all'))
    await gridShows(tab.root, ['a3', 'a2', 'a1'])
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS))
    log.stop()
    expect(resultCountShown(tab.root)).toBe(false)
    const three = galleryText('mggl.result_count', { count: localeCount(3) })
    expect(log.announcements.filter((a) => a.text === three)).toEqual([{ politeness: 'polite', text: three }])
  })

  it('MGGL-C-063.4 selecting three tiles shows "3 selected" and no further item count', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, seedThree)
    await gridShows(tab.root, ['a3', 'a2', 'a1'])
    fireEvent.click(await findIn(tab.root, 'mggl.select'))
    for (const id of ['a3', 'a2', 'a1']) fireEvent.click(tileOf(tab.root, id))
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.selection_count')).toBe(galleryText('mggl.selected_count', { count: localeCount(3) })))
    expect(await textOf(tab.root, 'mggl.selection_count')).toBe('3 selected')
    expect(itemCountsOn(tab.root)).toEqual(['3 items'])
    expect(normalisedText(within(tab.root).getByTestId('mggl.storage'))).toContain('3 items')
  })
})

describe('SB-1 equal announcements', () => {
  it('MGGL-C-060.4 MGGL-C-063.3 SB-1 two filter changes with the same count are each announced once', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedInOrder(d, [
        { id: 'i1', chat: 'A' },
        { id: 'i2', chat: 'A' },
        { id: 'v1', chat: 'A', type: 'video' },
        { id: 'v2', chat: 'A', type: 'video' },
      ])
    })
    await gridShows(tab.root, ['v2', 'v1', 'i2', 'i1'])
    const two = galleryText('mggl.result_count', { count: localeCount(2) })
    const log = recordAnnouncements()
    fireEvent.click(await findIn(tab.root, 'mggl.filter.type.images'))
    await gridShows(tab.root, ['i2', 'i1'])
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS))
    expect(log.announcements.filter((a) => a.text === two)).toHaveLength(1)
    fireEvent.click(await findIn(tab.root, 'mggl.filter.type.videos'))
    await gridShows(tab.root, ['v2', 'v1'])
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS))
    log.stop()
    expect(log.announcements.filter((a) => a.text === two)).toEqual([
      { politeness: 'polite', text: two },
      { politeness: 'polite', text: two },
    ])
  })
})
