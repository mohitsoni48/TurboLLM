// An open gallery follows the parent's `media.added` and `media.deleted` notices without a reload, keeps items a fork
// still references, marks an open viewer deleted, re-reads the summary once per burst, and catches up after its
// event connection returns or the daemon replaces missed notices by a snapshot (checks.md flow:mggl-live-updates,
// flow:mggl-live-shared-references, flow:mggl-viewer-deleted-elsewhere, flow:mggl-reconnect-catch-up,
// flow:mggl-import-live-other-browser; plan SB-19). Runs the real app over the gallery daemon; "another client" is the
// daemon acting on its own, as another browser's request would make it (plan section 2, useGalleryNotices,
// lib/mggl-stream.ts, gallery-list.ts).
import { closeGalleryApp, findIn, gridShows, openGalleryApp, openTab, placePageMarker, textOf, tileIds, tileOf } from '../../test/mggl-app'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GalleryDaemon } from '../../test/mggl-gallery-daemon'
import { galleryText, localeCount, localeSize, normalisedText } from '../../test/mggl-spec'
import { seedChatsAB, seedInOrder, T0 } from '../../test/mggl-scenes'

vi.setConfig({ testTimeout: 60_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

const storageText = (bytes: number, count: number) => galleryText('mggl.storage', { size: localeSize(bytes), count: localeCount(count) })
const summaryReads = (d: GalleryDaemon) => d.galleryRequestsTo('GET', /^\/api\/v1\/media\/summary$/).length
const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function seedTwoChats(d: GalleryDaemon): void {
  seedChatsAB(d)
  seedInOrder(d, [
    { id: 'a1', chat: 'A', fields: { bytes: 2_000_000 } },
    { id: 'a2', chat: 'A', type: 'video', fields: { bytes: 3_000_000 } },
    { id: 'b1', chat: 'B', fields: { bytes: 1_000_000 } },
    { id: 'b2', chat: 'B', type: 'video', fields: { bytes: 4_000_000 } },
  ])
}

describe('notices update the open gallery', () => {
  it('MGGL-C-005.1 a job finishing while the gallery is open adds its item at the top without a reload', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, seedTwoChats)
    await gridShows(tab.root, ['b2', 'b1', 'a2', 'a1'])
    const marker = placePageMarker()
    await daemon.add({ id: 'new1', createdAt: T0 + 3_600_000, refs: [{ chatId: 'B', messageId: 'B-m6' }] })
    await gridShows(tab.root, ['new1', 'b2', 'b1', 'a2', 'a1'])
    expect(marker.isConnected).toBe(true)
  })

  it('MGGL-C-005.1 MGGL-C-005.3 repeated, unknown and out-of-order notices change the grid once', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, seedTwoChats)
    await gridShows(tab.root, ['b2', 'b1', 'a2', 'a1'])
    const late = await daemon.add({ id: 'new1', createdAt: T0 + 3_600_000, refs: [{ chatId: 'B', messageId: 'B-m6' }] })
    await daemon.send('media.added', { id: 'new1', origin: late.origin })
    await daemon.send('media.deleted', { id: 'never-shown', origin: { kind: 'api' } })
    await gridShows(tab.root, ['new1', 'b2', 'b1', 'a2', 'a1'])
    await daemon.deleteElsewhere('b1')
    await daemon.send('media.deleted', { id: 'b1', origin: { kind: 'chat', conversation: 'B', message: 'B-m6' } })
    await daemon.send('media.added', { id: 'b1', origin: { kind: 'chat', conversation: 'B', message: 'B-m6' } })
    await settle(500)
    await gridShows(tab.root, ['new1', 'b2', 'a2', 'a1'])
  })

  it('MGGL-C-005.2 deleting a chat in another tab removes its unshared items and lowers the storage figure by their size, re-reading the summary once', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, seedTwoChats)
    await gridShows(tab.root, ['b2', 'b1', 'a2', 'a1'])
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.storage')).toBe(storageText(10_000_000, 4)))
    const marker = placePageMarker()
    const readsBefore = summaryReads(daemon)
    await daemon.deleteChatElsewhere('A')
    await gridShows(tab.root, ['b2', 'b1'])
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.storage')).toBe(storageText(5_000_000, 2)))
    await settle(1500)
    expect(summaryReads(daemon) - readsBefore).toBe(1)
    expect(marker.isConnected).toBe(true)
  })

  it('MGGL-C-005.3 deleting one message on another client removes only that message\'s unshared item', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, seedTwoChats)
    await gridShows(tab.root, ['b2', 'b1', 'a2', 'a1'])
    const b1Message = daemon.items.get('b1')?.refs[0].messageId as string
    await daemon.deleteMessageElsewhere('B', b1Message)
    await gridShows(tab.root, ['b2', 'a2', 'a1'])
  })

  it('MGGL-C-005.4 with a videos filter an image finishing adds no tile and leaves the count, while the storage figure rises by its size', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, seedTwoChats)
    await gridShows(tab.root, ['b2', 'b1', 'a2', 'a1'])
    fireEvent.click(await findIn(tab.root, 'mggl.filter.type.videos'))
    await gridShows(tab.root, ['b2', 'a2'])
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.result_count')).toBe(galleryText('mggl.result_count', { count: 2 })))
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.storage')).toBe(storageText(10_000_000, 4)))
    await daemon.add({ id: 'img2', type: 'image', bytes: 500_000, createdAt: T0 + 3_600_000, refs: [{ chatId: 'B', messageId: 'B-m6' }] })
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.storage')).toBe(storageText(10_500_000, 5)))
    expect(tileIds(tab.root)).toEqual(['b2', 'a2'])
    expect(await textOf(tab.root, 'mggl.result_count')).toBe(galleryText('mggl.result_count', { count: 2 }))
    await daemon.add({ id: 'vid2', type: 'video', bytes: 500_000, createdAt: T0 + 3_700_000, refs: [{ chatId: 'B', messageId: 'B-m6' }] })
    await gridShows(tab.root, ['vid2', 'b2', 'a2'])
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.result_count')).toBe(galleryText('mggl.result_count', { count: 3 })))
  })

  it('MGGL-C-005.5 a viewer open on an item deleted from another client shows the deleted text and offers no download', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, seedTwoChats)
    await gridShows(tab.root, ['b2', 'b1', 'a2', 'a1'])
    fireEvent.click(tileOf(tab.root, 'b1'))
    const viewer = await findIn(tab.root, 'mggl.viewer')
    await findIn(viewer, 'mggl.viewer.download')
    const marker = placePageMarker()
    await daemon.deleteElsewhere('b1')
    const deleted = await findIn(viewer, 'mggl.viewer.deleted')
    expect(normalisedText(deleted)).toBe(galleryText('mgen.media.deleted'))
    expect(within(viewer).queryByTestId('mggl.viewer.download')).toBeNull()
    expect(marker.isConnected).toBe(true)
  })

  it('MGGL-C-005.6 an item made and another deleted while the event connection was down are shown and gone once it returns, as a fresh open shows', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, seedTwoChats)
    await gridShows(tab.root, ['b2', 'b1', 'a2', 'a1'])
    const marker = placePageMarker()
    await act(async () => daemon.media.dropConnection())
    await daemon.add({ id: 'new1', createdAt: T0 + 3_600_000, refs: [{ chatId: 'A', messageId: 'A-m6' }] })
    await daemon.deleteElsewhere('b2')
    await settle(300)
    expect(tileIds(tab.root)).toEqual(['b2', 'b1', 'a2', 'a1'])
    await act(async () => daemon.media.restoreConnection())
    await gridShows(tab.root, ['new1', 'b1', 'a2', 'a1'], 30_000)
    const caughtUpFigure = await textOf(tab.root, 'mggl.storage')
    const fresh = await openTab('/workspace/media')
    await gridShows(fresh.root, ['new1', 'b1', 'a2', 'a1'])
    await waitFor(async () => expect(await textOf(fresh.root, 'mggl.storage')).toBe(caughtUpFigure))
    expect(marker.isConnected).toBe(true)
  })

  it('MGGL-C-005.6 SB-19 a snapshot that replaces missed notices makes the open gallery re-read its loaded range', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, seedTwoChats)
    await gridShows(tab.root, ['b2', 'b1', 'a2', 'a1'])
    daemon.seed({ id: 'missed', createdAt: T0 + 3_600_000, refs: [{ chatId: 'A', messageId: 'A-m6' }] })
    const gone = daemon.items.get('a2')
    if (gone) gone.deleted = true
    await daemon.send('mgen.snapshot', { status: { availability: 'ready', modes: [], backend: 'comfyui', phase: 'idle', hold_reason: null, queued: 0, running: null, model: null, storage: null, link: null }, availability: { state: 'ready', modes: [] }, queue: { phase: 'idle', hold_reason: null, queued: 0, running: null, model: null, jobs: [] }, jobs: [] })
    await gridShows(tab.root, ['missed', 'b2', 'b1', 'a1'], 15_000)
  })

  it('MGGL-C-005.7 importing a with-media export in another browser adds its items to the open gallery in created-time order without a reload', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedTwoChats(d)
      d.answerNextImport(() => {
        d.addChat('I', 'Imported trip', T0 + 9_000_000)
        for (const [id, createdAt] of [['i1', T0 + 1_000], ['i2', T0 + 61_500], ['i3', T0 + 64_500]] as const) {
          const item = d.seed({ id, createdAt, refs: [{ chatId: 'I', messageId: `I-m${id}` }] })
          d.media.emit('media.added', { id, origin: item.origin })
        }
        return { status: 201, body: { id: 'I', skipped: 0 } }
      })
    })
    await gridShows(tab.root, ['b2', 'b1', 'a2', 'a1'])
    const marker = placePageMarker()
    const other = await openTab('/workspace/chat')
    const input = await findIn(other.root, 'chat.import.input')
    const archive = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3])], 'export-three.turbollm-chat.zip', { type: 'application/zip' })
    await act(async () => {
      fireEvent.change(input, { target: { files: [archive] } })
    })
    await gridShows(tab.root, ['i3', 'b2', 'b1', 'i2', 'a2', 'a1', 'i1'], 15_000)
    expect(marker.isConnected).toBe(true)
  })
})

describe('items a fork still references', () => {
  /** S "Owl notes" with s1, s2, s3 on m2, m4, m6, fork F at m4 (s1, s2); Q "Heron log" with q1, q2, fork QF (q1, q2);
   *  B with b1 on m2 and b2 on m4, unshared. */
  function seedShared(d: GalleryDaemon): void {
    d.addChat('S', 'Owl notes', T0)
    d.addChat('F', 'Owl notes (fork)', T0 + 1000)
    d.addChat('Q', 'Heron log', T0 + 2000)
    d.addChat('QF', 'Heron log (fork)', T0 + 3000)
    d.addChat('B', 'Trip ideas', T0 + 4000)
    const at = (n: number) => T0 + 10_000 + n * 1000
    d.seed({ id: 's1', bytes: 1_000_000, createdAt: at(1), refs: [{ chatId: 'S', messageId: 'S-m2' }, { chatId: 'F', messageId: 'F-m2' }] })
    d.seed({ id: 's2', bytes: 2_000_000, createdAt: at(2), refs: [{ chatId: 'S', messageId: 'S-m4' }, { chatId: 'F', messageId: 'F-m4' }] })
    d.seed({ id: 's3', bytes: 3_000_000, createdAt: at(3), refs: [{ chatId: 'S', messageId: 'S-m6' }] })
    d.seed({ id: 'q1', bytes: 1_500_000, createdAt: at(4), refs: [{ chatId: 'Q', messageId: 'Q-m2' }, { chatId: 'QF', messageId: 'QF-m2' }] })
    d.seed({ id: 'q2', bytes: 2_500_000, createdAt: at(5), refs: [{ chatId: 'Q', messageId: 'Q-m4' }, { chatId: 'QF', messageId: 'QF-m4' }] })
    d.seed({ id: 'b1', bytes: 500_000, createdAt: at(6), refs: [{ chatId: 'B', messageId: 'B-m2' }] })
    d.seed({ id: 'b2', bytes: 700_000, createdAt: at(7), refs: [{ chatId: 'B', messageId: 'B-m4' }] })
  }

  it('MGGL-C-005.2 MGGL-C-005.3 MGGL-C-005.8 deleting messages and chats removes only items no other message references, and the figure follows', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, seedShared)
    await gridShows(tab.root, ['b2', 'b1', 'q2', 'q1', 's3', 's2', 's1'])
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.storage')).toBe(storageText(11_200_000, 7)))
    const marker = placePageMarker()

    await daemon.deleteMessageElsewhere('B', 'B-m2')
    await gridShows(tab.root, ['b2', 'q2', 'q1', 's3', 's2', 's1'])
    await daemon.deleteMessageElsewhere('S', 'S-m2')
    await settle(500)
    await gridShows(tab.root, ['b2', 'q2', 'q1', 's3', 's2', 's1'])
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.storage')).toBe(storageText(10_700_000, 6)))

    await daemon.deleteChatElsewhere('S')
    await gridShows(tab.root, ['b2', 'q2', 'q1', 's2', 's1'])
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.storage')).toBe(storageText(7_700_000, 5)))

    await daemon.deleteChatElsewhere('Q')
    await settle(1000)
    await gridShows(tab.root, ['b2', 'q2', 'q1', 's2', 's1'])
    expect(await textOf(tab.root, 'mggl.storage')).toBe(storageText(7_700_000, 5))
    expect(marker.isConnected).toBe(true)
  })
})
