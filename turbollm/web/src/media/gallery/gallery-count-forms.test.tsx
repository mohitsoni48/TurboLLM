// Counts are worded for their number (checks.md flow:mggl-count-forms, MGGL-C-062.1 to .6): the storage figure, a
// filter's result count and its announcement, a video tile's duration and name, the export dialog's detail, the
// import's skipped line and the forwarding device's figure each read the `one` form for 1 and the `other` form for 2,
// never "1 items". Runs the real app over the gallery daemon (plan section 2: count-text.ts through every caller,
// R26-R3); expected texts are the spec's forms (vector mggl_count_text).
import { closeGalleryApp, findIn, gridShows, openGalleryApp, textOf, tileOf } from '../../test/mggl-app'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { recordAnnouncements } from '../../test/mgen-a11y'
import type { GalleryDaemon } from '../../test/mggl-gallery-daemon'
import { galleryText, localeCount, localeSize, normalisedText } from '../../test/mggl-spec'
import { conversationMessages, seedChatsAB, seedInOrder, T0 } from '../../test/mggl-scenes'

vi.setConfig({ testTimeout: 40_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

const NEVER = /\b1 (items|files|seconds|media files)\b/

function seedOneImage(d: GalleryDaemon): void {
  seedChatsAB(d)
  seedInOrder(d, [{ id: 'a1', chat: 'A', fields: { bytes: 1_200_000 } }])
}

describe('flow:mggl-count-forms', () => {
  it('MGGL-C-062.1 one item reads the one form of the storage figure, and two items its other form', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, seedOneImage)
    await gridShows(tab.root, ['a1'])
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.storage')).toBe(galleryText('mggl.storage', { size: localeSize(1_200_000), count: localeCount(1) })))
    expect(await textOf(tab.root, 'mggl.storage')).toMatch(/used by 1 item$/)
    await daemon.add({ id: 'b1', type: 'video', bytes: 1_200_000, durationS: 1, createdAt: T0 + 3_600_000, refs: [{ chatId: 'B', messageId: 'B-m2' }] })
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.storage')).toBe(galleryText('mggl.storage', { size: localeSize(2_400_000), count: localeCount(2) })))
    expect(await textOf(tab.root, 'mggl.storage')).toMatch(/used by 2 items$/)
  })

  it('MGGL-C-062.2 a filter matching exactly one item shows and announces "1 item", once', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedInOrder(d, [
        { id: 'a1', chat: 'A' },
        { id: 'b1', chat: 'B', type: 'video' },
      ])
    })
    await gridShows(tab.root, ['b1', 'a1'])
    const log = recordAnnouncements()
    fireEvent.click(await findIn(tab.root, 'mggl.filter.type.images'))
    await gridShows(tab.root, ['a1'])
    const one = galleryText('mggl.result_count', { count: localeCount(1) })
    expect(one).toBe('1 item')
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.result_count')).toBe(one))
    await new Promise((resolve) => setTimeout(resolve, 1000))
    log.stop()
    expect(log.announcements.filter((a) => a.text === one)).toEqual([{ politeness: 'polite', text: one }])
    expect(log.announcements.some((a) => NEVER.test(a.text))).toBe(false)
  })

  it('MGGL-C-062.3 the export dialog of a chat with exactly one generated image reads "1 file, about …"', async () => {
    const { tab } = await openGalleryApp('/workspace/chat/A', {}, (d) => {
      d.addChat('A', 'Fox studies', T0, conversationMessages('A', 4))
      d.exportPlans.set('A', { files: 1, bytes: 1_200_000, entries: 2, archive_bytes: 1_201_000, decision: 'allowed' })
    })
    const user = userEvent.setup()
    await user.click(await waitFor(() => within(tab.root).getByTitle('Share or export this chat'), { timeout: 15_000 }))
    await user.click(await findIn(tab.root, 'chat.export.action'))
    const dialog = await findIn(tab.root, 'mggl.export.dialog')
    const expected = galleryText('mggl.export.include_media_detail', { count: localeCount(1), size: localeSize(1_200_000) })
    expect(expected.startsWith('1 file, about ')).toBe(true)
    await waitFor(() => expect(normalisedText(within(dialog).getByTestId('mggl.export.include_media_detail'))).toBe(expected))
  })

  it('MGGL-C-062.4 an import that leaves out exactly one media entry reads the one form of the skipped line', async () => {
    const { tab } = await openGalleryApp('/workspace/chat/A', {}, (d) => {
      d.addChat('A', 'Fox studies', T0, conversationMessages('A', 2))
      d.answerNextImport(() => {
        d.addChat('I', 'Imported I', T0 + 9_000_000, conversationMessages('I', 2))
        return { status: 201, body: { id: 'I', skipped: 1 } }
      })
    })
    const input = (await findIn(tab.root, 'chat.import.input')) as HTMLInputElement
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File([new Uint8Array([0x50, 0x4b, 3, 4])], 'import-text-entry.turbollm-chat.zip')] } })
    })
    const expected = galleryText('mggl.import.skipped', { count: localeCount(1) })
    expect(expected).toBe('1 media file could not be imported and was left out.')
    await waitFor(async () => expect(normalisedText(await findIn(tab.root, 'mggl.import.result'))).toBe(expected))
  })

  it('MGGL-C-062.5 a video one second long reads "1 second" on its tile and in its name', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedInOrder(d, [
        { id: 'b1', chat: 'B', type: 'video', fields: { durationS: 1 } },
        { id: 'b2', chat: 'B', type: 'video', fields: { durationS: 2 } },
      ])
    })
    await gridShows(tab.root, ['b2', 'b1'])
    const one = galleryText('mggl.tile.duration', { seconds: localeCount(1) })
    expect(one).toBe('1 second')
    expect(normalisedText(within(tileOf(tab.root, 'b1')).getByTestId('mggl.tile.duration'))).toBe(one)
    expect(tileOf(tab.root, 'b1').getAttribute('aria-label') ?? '').toContain(one)
    expect(tileOf(tab.root, 'b1').getAttribute('aria-label') ?? '').not.toMatch(NEVER)
    expect(normalisedText(within(tileOf(tab.root, 'b2')).getByTestId('mggl.tile.duration'))).toBe(galleryText('mggl.tile.duration', { seconds: localeCount(2) }))
  })

  it('MGGL-C-062.6 a forwarding device whose media host holds one item reads the one form of the remote figure', async () => {
    const { tab } = await openGalleryApp('/workspace/media', { forwarding: { machine: 'studio-pc' } }, (d) => {
      d.addChat('P', 'Phone chat', T0)
      seedInOrder(d, [{ id: 'f1', chat: 'P', fields: { bytes: 1_200_000 } }])
      d.setSummary({ total: { count: 1, bytes: 1_200_000 }, image: { count: 1, bytes: 1_200_000 }, video: { count: 0, bytes: 0 } })
    })
    await gridShows(tab.root, ['f1'])
    const expected = galleryText('mggl.storage_remote', { size: localeSize(1_200_000), machine: 'studio-pc', count: localeCount(1) })
    expect(expected.endsWith('stored on studio-pc (1 item)')).toBe(true)
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.storage')).toBe(expected))
  })
})
