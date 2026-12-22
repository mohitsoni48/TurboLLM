// The storage figure is the parent's storage summary read under the page's credential, formatted by the locale,
// unchanged by filters, and lower at once after a delete (checks.md flow:mggl-storage-figure, flow:mggl-locale-sizes).
// Runs the real app at `/workspace/media` over the gallery daemon (plan section 2, storage-figure.ts and the header;
// section 5, `GET /api/v1/media/summary`).
import { closeGalleryApp, findIn, gridShows, openGalleryApp, textOf } from '../../test/mggl-app'
import { fireEvent, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GalleryDaemon } from '../../test/mggl-gallery-daemon'
import { galleryText, localeCount, localeSize } from '../../test/mggl-spec'
import { seedChatsAB, seedInOrder } from '../../test/mggl-scenes'

vi.setConfig({ testTimeout: 30_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

const storageText = (bytes: number, count: number, locale = 'en-US') => galleryText('mggl.storage', { size: localeSize(bytes, locale), count: localeCount(count, locale) })

/** Three images of 1, 2 and 3 MB and one 10 MB video under chat A. */
function seedSixteen(d: GalleryDaemon): void {
  seedChatsAB(d)
  seedInOrder(d, [
    { id: 'i1', chat: 'A', fields: { bytes: 1_000_000 } },
    { id: 'i2', chat: 'A', fields: { bytes: 2_000_000 } },
    { id: 'i3', chat: 'A', fields: { bytes: 3_000_000 } },
    { id: 'v1', chat: 'A', type: 'video', fields: { bytes: 10_000_000 } },
  ])
}

describe('the storage figure', () => {
  it('MGGL-C-009.4 with images of 1, 2 and 3 MB and a 10 MB video the figure reads 16 MB used by 4 items', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, seedSixteen)
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.storage')).toBe(storageText(16_000_000, 4)))
  })

  it('MGGL-C-009.1 the figure shows the parent summary read under the page\'s credential, never a sum of the listing', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', { credential: 'remote_with_media', browser: 'remote' }, (d) => {
      seedSixteen(d)
      d.setSummary({ total: { count: 5, bytes: 16_500_000 }, image: { count: 4, bytes: 6_500_000 }, video: { count: 1, bytes: 10_000_000 } })
    })
    await gridShows(tab.root, ['v1', 'i3', 'i2', 'i1'])
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.storage')).toBe(storageText(16_500_000, 5)))
    expect(daemon.galleryRequestsTo('GET', /^\/api\/v1\/media\/summary$/).length).toBeGreaterThan(0)
  })

  it('MGGL-C-009.3 changing a filter does not change the figure', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, seedSixteen)
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.storage')).toBe(storageText(16_000_000, 4)))
    fireEvent.click(await findIn(tab.root, 'mggl.filter.type.videos'))
    await gridShows(tab.root, ['v1'])
    expect(await textOf(tab.root, 'mggl.storage')).toBe(storageText(16_000_000, 4))
  })

  it('MGGL-C-008.5 MGGL-C-009.2 after an item is deleted the figure is lower by its byte size at once', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, seedSixteen)
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.storage')).toBe(storageText(16_000_000, 4)))
    await daemon.deleteElsewhere('i2')
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.storage')).toBe(storageText(14_000_000, 3)))
  })

  it('MGGL-C-009.1 boundary: an empty store reads 0 items', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, seedChatsAB)
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.storage')).toBe(storageText(0, 0)))
  })
})

describe('sizes follow the locale', () => {
  it('MGGL-C-061.2 in de-DE the storage figure shows a fractional size with a comma; en-US uses a period (control)', async () => {
    const seedFraction = (d: GalleryDaemon) => {
      seedChatsAB(d)
      seedInOrder(d, [
        { id: 'i1', chat: 'A', fields: { bytes: 500_000 } },
        { id: 'i2', chat: 'A', fields: { bytes: 500_000 } },
        { id: 'i3', chat: 'A', fields: { bytes: 500_000 } },
      ])
    }
    const language = vi.spyOn(navigator, 'language', 'get').mockReturnValue('de-DE')
    const german = await openGalleryApp('/workspace/media', {}, seedFraction)
    await waitFor(async () => expect(await textOf(german.tab.root, 'mggl.storage')).toContain(localeSize(1_500_000, 'de-DE')))
    expect(localeSize(1_500_000, 'de-DE')).toContain(',')
    expect(await textOf(german.tab.root, 'mggl.storage')).not.toContain('1.5')
    closeGalleryApp()
    language.mockReturnValue('en-US')
    const english = await openGalleryApp('/workspace/media', {}, seedFraction)
    await waitFor(async () => expect(await textOf(english.tab.root, 'mggl.storage')).toBe(storageText(1_500_000, 3)))
  })
})
