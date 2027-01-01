// Deleting from the gallery asks first with the right title and body, sends one Media delete per item, removes the
// item from the gallery and shows the deleted marker in every chat that showed it, survives repeated and raced
// confirms without an error, and selects several items by pointer or keyboard (checks.md flow:mggl-delete-one,
// flow:mggl-delete-shared-and-api, flow:mggl-delete-many, flow:mggl-delete-races, flow:mggl-web-multi-select). Runs
// the real app over the gallery daemon; a chat tab is a second app instance on the same daemon (plan section 2,
// GalleryDeleteDialog, delete-confirm.ts, selection.ts, useGalleryNotices; section 3, the
// `chat.message.media.deleted` wrapper of SF-7).
import { anywhere, closeGalleryApp, findIn, gridShows, openGalleryApp, openTab, tileIds, tileOf } from '../../test/mggl-app'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GalleryDaemon } from '../../test/mggl-gallery-daemon'
import { galleryText, localeCount, normalisedText } from '../../test/mggl-spec'
import { chatWithMedia, seedChatsAB, seedInOrder, T0 } from '../../test/mggl-scenes'

vi.setConfig({ testTimeout: 40_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

const deletes = (d: GalleryDaemon, id?: string) => d.galleryRequestsTo('DELETE', id ? new RegExp(`^/api/v1/media/${id}$`) : /^\/api\/v1\/media\/[^/]+$/)

/** Opens item `mediaId` in the viewer and its delete confirmation. */
async function askToDelete(root: HTMLElement, mediaId: string): Promise<HTMLElement> {
  await waitFor(() => tileOf(root, mediaId))
  fireEvent.click(tileOf(root, mediaId))
  const viewer = await findIn(root, 'mggl.viewer')
  fireEvent.click(within(viewer).getByTestId('mggl.viewer.delete'))
  return findIn(root, 'mggl.delete.dialog')
}

const dialogText = (dialog: HTMLElement, part: 'title' | 'body') => normalisedText(within(dialog).getByTestId(`mggl.delete.${part}`))

/** Error toasts or an error line on screen. */
function errorsShown(): Element[] {
  return [...document.querySelectorAll('[data-sonner-toast][data-type="error"], [data-testid="mggl.viewer.error"], [role="alert"]')].filter((e) => normalisedText(e) !== '')
}

function selectedIds(root: HTMLElement): string[] {
  return [...root.querySelectorAll('[data-testid="mggl.tile.selected"]')].map((mark) => mark.closest('[data-testid="mggl.tile"]')?.getAttribute('data-media-id') ?? '')
}

/** Chat B "Trip ideas" showing b1 on B-m2, and b2 on B-m4. */
function seedChatB(d: GalleryDaemon): void {
  chatWithMedia(d, 'B', 'Trip ideas', T0, [{ id: 'B-m1', role: 'user' }, { id: 'B-m2', media: { id: 'b1' } }, { id: 'B-m3', role: 'user' }, { id: 'B-m4', media: { id: 'b2' } }])
  d.seed({ id: 'b1', createdAt: T0 + 1000, refs: [{ chatId: 'B', messageId: 'B-m2' }] })
  d.seed({ id: 'b2', createdAt: T0 + 2000, refs: [{ chatId: 'B', messageId: 'B-m4' }] })
}

describe('deleting one item', () => {
  it('MGGL-C-008.1 delete on one item shows the one-item title with the image word and the body naming its chat', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, seedChatB)
    const dialog = await askToDelete(tab.root, 'b1')
    expect(dialogText(dialog, 'title')).toBe(galleryText('mggl.delete.title_one', { type: galleryText('mggl.type.image') }))
    expect(dialogText(dialog, 'body')).toBe(galleryText('mggl.delete.body_one', { chat: 'Trip ideas' }))
  })

  it('MGGL-C-008.2 cancelling, by the cancel control or Escape, leaves the item in the gallery and sends no delete', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, seedChatB)
    let dialog = await askToDelete(tab.root, 'b1')
    fireEvent.click(within(dialog).getByTestId('mggl.delete.cancel'))
    await waitFor(() => expect(anywhere('mggl.delete.dialog')).toBeNull())
    const viewer = await findIn(tab.root, 'mggl.viewer')
    fireEvent.click(within(viewer).getByTestId('mggl.viewer.delete'))
    dialog = await findIn(tab.root, 'mggl.delete.dialog')
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => expect(anywhere('mggl.delete.dialog')).toBeNull())
    expect(deletes(daemon)).toHaveLength(0)
    expect(daemon.items.get('b1')?.deleted).toBe(false)
    fireEvent.click(within(viewer).getByTestId('mggl.viewer.close'))
    await gridShows(tab.root, ['b2', 'b1'])
  })

  it('MGGL-C-008.3 confirming sends one Media delete, removes the item from the gallery, and the open chat tab shows the deleted marker where it was', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, seedChatB)
    const chatTab = await openTab('/workspace/chat/B')
    await waitFor(() => expect(chatTab.root.querySelector('[data-testid="chat.message.media"][data-media-id="b1"]')).not.toBeNull(), { timeout: 15_000 })
    const dialog = await askToDelete(tab.root, 'b1')
    fireEvent.click(within(dialog).getByTestId('mggl.delete.confirm'))
    await waitFor(() => expect(deletes(daemon, 'b1')).toHaveLength(1))
    await waitFor(() => expect(tileIds(tab.root)).toEqual(['b2']))
    const marker = await waitFor(() => {
      const row = chatTab.root.querySelector('[data-testid="chat.message"][data-message-id="B-m2"]')
      const found = row?.querySelector('[data-testid="chat.message.media.deleted"]')
      if (!found) throw new Error('the chat tab shows no chat.message.media.deleted in B-m2')
      return found
    })
    expect(normalisedText(marker)).toBe(galleryText('mgen.media.deleted'))
    expect(deletes(daemon)).toHaveLength(1)
  })

  it('MGGL-C-008.6 confirming twice in quick succession deletes the item once and shows no error', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, seedChatB)
    const dialog = await askToDelete(tab.root, 'b1')
    const confirm = within(dialog).getByTestId('mggl.delete.confirm')
    fireEvent.click(confirm)
    fireEvent.click(confirm)
    await waitFor(() => expect(tileIds(tab.root)).toEqual(['b2']))
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(deletes(daemon, 'b1')).toHaveLength(1)
    expect(errorsShown()).toEqual([])
  })

  it('MGGL-C-008.7 deleting an item another tab already deleted removes it from the grid and shows no error', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, seedChatB)
    const dialog = await askToDelete(tab.root, 'b2')
    const elsewhere = daemon.items.get('b2')
    if (elsewhere) elsewhere.deleted = true
    fireEvent.click(within(dialog).getByTestId('mggl.delete.confirm'))
    await waitFor(() => expect(tileIds(tab.root)).toEqual(['b1']))
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(errorsShown()).toEqual([])
  })
})

describe('items with several chats or none', () => {
  it('MGGL-C-008.8 an item referenced by a source chat and a fork shows the count body with 2, and confirming shows the deleted marker in both chats', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, (d) => {
      chatWithMedia(d, 'S', 'Owl notes', T0, [{ id: 'S-m1', role: 'user' }, { id: 'S-m2', media: { id: 's1' } }])
      chatWithMedia(d, 'F', 'Owl notes fork', T0 + 1000, [{ id: 'F-m1', role: 'user' }, { id: 'F-m2', media: { id: 's1' } }])
      d.seed({ id: 's1', createdAt: T0 + 2000, refs: [{ chatId: 'S', messageId: 'S-m2' }, { chatId: 'F', messageId: 'F-m2' }] })
    })
    const sourceTab = await openTab('/workspace/chat/S')
    const forkTab = await openTab('/workspace/chat/F')
    for (const chatTab of [sourceTab, forkTab]) {
      await waitFor(() => expect(chatTab.root.querySelector('[data-testid="chat.message.media"][data-media-id="s1"]')).not.toBeNull(), { timeout: 15_000 })
    }
    const dialog = await askToDelete(tab.root, 's1')
    expect(dialogText(dialog, 'title')).toBe(galleryText('mggl.delete.title_one', { type: galleryText('mggl.type.image') }))
    expect(dialogText(dialog, 'body')).toBe(galleryText('mggl.delete.body_count', { count: localeCount(2) }))
    fireEvent.click(within(dialog).getByTestId('mggl.delete.confirm'))
    await waitFor(() => expect(deletes(daemon, 's1')).toHaveLength(1))
    for (const chatTab of [sourceTab, forkTab]) {
      await waitFor(() => expect(normalisedText(chatTab.root.querySelector('[data-testid="chat.message.media.deleted"]'))).toBe(galleryText('mgen.media.deleted')))
    }
  })

  it('MGGL-C-008.8 boundary: an item shared by a source and two forks shows the count body with 3', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, (d) => {
      for (const [id, title] of [['S', 'Owl notes'], ['F1', 'Fork one'], ['F2', 'Fork two']]) d.addChat(id, title, T0)
      d.seed({ id: 's1', createdAt: T0 + 2000, refs: ['S', 'F1', 'F2'].map((chatId) => ({ chatId, messageId: `${chatId}-m2` })) })
    })
    const dialog = await askToDelete(tab.root, 's1')
    expect(dialogText(dialog, 'body')).toBe(galleryText('mggl.delete.body_count', { count: localeCount(3) }))
  })

  it('MGGL-C-008.9 delete on an item made through the API shows the one-item title with the image word and the body without a chat', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedInOrder(d, [{ id: 'p1', api: true }])
    })
    const dialog = await askToDelete(tab.root, 'p1')
    expect(dialogText(dialog, 'title')).toBe(galleryText('mggl.delete.title_one', { type: galleryText('mggl.type.image') }))
    expect(dialogText(dialog, 'body')).toBe(galleryText('mggl.delete.body_no_chat'))
  })

  it('MGGL-C-008.9 a forwarded item as seen on the media host has the body without a chat too', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedInOrder(d, [{ id: 'f1', forwardedFrom: 'Pixel 8' }])
    })
    const dialog = await askToDelete(tab.root, 'f1')
    expect(dialogText(dialog, 'body')).toBe(galleryText('mggl.delete.body_no_chat'))
  })
})

describe('deleting several items', () => {
  function seedFive(d: GalleryDaemon): void {
    seedChatsAB(d)
    seedInOrder(d, ['x1', 'x2', 'x3', 'x4', 'x5'].map((id, index) => ({ id, chat: index % 2 === 0 ? 'A' : 'B', type: index === 1 ? ('video' as const) : ('image' as const) })))
  }

  it('MGGL-C-008.4 selecting three items and deleting asks once with the many title showing 3 and removes all three with three Media deletes', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, seedFive)
    await gridShows(tab.root, ['x5', 'x4', 'x3', 'x2', 'x1'])
    const remove = await findIn(tab.root, 'mggl.delete')
    expect((remove as HTMLButtonElement).disabled || remove.getAttribute('aria-disabled') === 'true').toBe(true)
    const select = await findIn(tab.root, 'mggl.select')
    expect(normalisedText(select)).toBe(galleryText('mggl.action.select'))
    fireEvent.click(select)
    for (const id of ['x5', 'x3', 'x1']) fireEvent.click(tileOf(tab.root, id))
    await waitFor(() => expect(selectedIds(tab.root).sort()).toEqual(['x1', 'x3', 'x5']))
    expect(normalisedText(within(tab.root).getByTestId('mggl.selection_count'))).toContain(localeCount(3))
    expect(anywhere('mggl.viewer')).toBeNull()
    fireEvent.click(within(tab.root).getByTestId('mggl.delete'))
    const dialogs = await screen.findAllByTestId('mggl.delete.dialog')
    expect(dialogs).toHaveLength(1)
    expect(dialogText(dialogs[0], 'title')).toBe(galleryText('mggl.delete.title_many', { count: localeCount(3) }))
    expect(dialogText(dialogs[0], 'body')).toBe(galleryText('mggl.delete.body_many'))
    fireEvent.click(within(dialogs[0]).getByTestId('mggl.delete.confirm'))
    await gridShows(tab.root, ['x4', 'x2'])
    expect(deletes(daemon).map((r) => r.path.split('/').pop()).sort()).toEqual(['x1', 'x3', 'x5'])
  })

  it('MGGL-W-004.1 Ctrl-click on three tiles then Delete opens one confirmation showing 3', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, seedFive)
    await gridShows(tab.root, ['x5', 'x4', 'x3', 'x2', 'x1'])
    for (const id of ['x5', 'x3', 'x1']) fireEvent.click(tileOf(tab.root, id), { ctrlKey: true })
    await waitFor(() => expect(selectedIds(tab.root).sort()).toEqual(['x1', 'x3', 'x5']))
    expect(anywhere('mggl.viewer')).toBeNull()
    fireEvent.keyDown(tileOf(tab.root, 'x1'), { key: 'Delete' })
    const dialogs = await screen.findAllByTestId('mggl.delete.dialog')
    expect(dialogs).toHaveLength(1)
    expect(dialogText(dialogs[0], 'title')).toBe(galleryText('mggl.delete.title_many', { count: localeCount(3) }))
  })

  it('MGGL-W-004.2 Shift-click from the first to the fifth tile selects five items, and Space after Select adds the focused tile', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedInOrder(d, Array.from({ length: 8 }, (_, index) => ({ id: `y${index + 1}`, chat: 'A' })))
    })
    const order = ['y8', 'y7', 'y6', 'y5', 'y4', 'y3', 'y2', 'y1']
    await gridShows(tab.root, order)
    fireEvent.click(tileOf(tab.root, order[0]), { ctrlKey: true })
    fireEvent.click(tileOf(tab.root, order[4]), { shiftKey: true })
    await waitFor(() => expect(selectedIds(tab.root).sort()).toEqual(order.slice(0, 5).sort()))
    expect(normalisedText(within(tab.root).getByTestId('mggl.selection_count'))).toContain(localeCount(5))
    const user = userEvent.setup()
    await user.click(within(tab.root).getByTestId('mggl.select'))
    tileOf(tab.root, order[6]).focus()
    await user.keyboard(' ')
    await waitFor(() => expect(selectedIds(tab.root)).toContain(order[6]))
  })
})
