// Open in chat goes to the message the item belongs to in the item's chat, scrolled into view with the item marked,
// switching to a branch not shown, and an item shared by a source chat and two forks is named and opened by the
// source while its origin message exists, then by the more recently updated fork (checks.md flow:mggl-open-in-chat,
// flow:mggl-shared-item-chat). Runs the real app, gallery and chat screens, over the gallery daemon (plan section 2,
// GalleryViewer and item-chat; section 3, the ChatScreen `?message=&media=` scroll and mark and the `chat.message`,
// `chat.message.media`, `chat.message.media.marked` wrappers of SF-7, `chat.branch.switcher`; section 5, activate per
// `branch_path` entry).
import { closeGalleryApp, findIn, gridShows, openGalleryApp, openTab, placePageMarker, tileOf } from '../../test/mggl-app'
import { fireEvent, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GalleryDaemon } from '../../test/mggl-gallery-daemon'
import { normalisedText } from '../../test/mggl-spec'
import { chatWithMedia, type MessagePlan, T0 } from '../../test/mggl-scenes'

vi.setConfig({ testTimeout: 40_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

/** The `chat.message` row of message `messageId`. */
function messageRow(root: HTMLElement, messageId: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[data-testid="chat.message"][data-message-id="${messageId}"]`)
}

/** Whether the marked result inside the row is item `mediaId`. */
function marksItem(row: HTMLElement, mediaId: string): boolean {
  const marked = row.querySelector('[data-testid="chat.message.media.marked"]')
  if (!marked) return false
  return marked.getAttribute('data-media-id') === mediaId || !!marked.querySelector(`[data-media-id="${mediaId}"]`) || !!marked.closest(`[data-media-id="${mediaId}"]`)
}

/** Records the elements the page scrolls into view. */
function watchScrolls(): Element[] {
  const scrolled: Element[] = []
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    writable: true,
    value(this: Element) {
      scrolled.push(this)
    },
  })
  return scrolled
}

async function openInChat(root: HTMLElement, mediaId: string): Promise<void> {
  await waitFor(() => tileOf(root, mediaId))
  fireEvent.click(tileOf(root, mediaId))
  const viewer = await findIn(root, 'mggl.viewer')
  fireEvent.click(within(viewer).getByTestId('mggl.viewer.open_in_chat'))
  await findIn(root, 'chat.screen', 15_000)
}

describe('open in chat', () => {
  it('MGGL-C-007.1 open in chat on an item from chat B opens chat B with the item\'s message in view and the item marked', async () => {
    const scrolled = watchScrolls()
    const plan: MessagePlan[] = Array.from({ length: 30 }, (_, index) => ({ id: `B-m${index + 1}` }))
    plan[4] = { id: 'B-m5', media: { id: 'b1' } }
    const { tab } = await openGalleryApp('/workspace/media', {}, (d) => {
      chatWithMedia(d, 'B', 'Trip ideas', T0, plan)
      d.seed({ id: 'b1', createdAt: T0 + 1000, refs: [{ chatId: 'B', messageId: 'B-m5' }] })
    })
    await openInChat(tab.root, 'b1')
    expect(tab.location()).toMatch(/\/B(\?|$)/)
    const row = await waitFor(() => {
      const found = messageRow(tab.root, 'B-m5')
      if (!found) throw new Error('no chat.message row for B-m5')
      return found
    })
    await waitFor(() => expect(marksItem(row, 'b1')).toBe(true))
    await waitFor(() => expect(scrolled.some((element) => row.contains(element) || element.contains(row))).toBe(true))
    expect(tab.root.querySelectorAll('[data-testid="chat.message.media.marked"]')).toHaveLength(1)
  })

  it('MGGL-C-007.3 open in chat on an item from a branch not shown opens the chat showing that branch with the item marked', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, (d) => {
      chatWithMedia(d, 'A', 'Fox studies', T0, [
        { id: 'A-m1', role: 'user' },
        { id: 'A-m2', role: 'assistant' },
        { id: 'A-m3a', media: { id: 'a1' }, variantGroup: 'g3', isActive: false },
        { id: 'A-m3b', media: { id: 'a2' }, variantGroup: 'g3', isActive: true },
      ])
      d.seed({ id: 'a1', createdAt: T0 + 1000, refs: [{ chatId: 'A', messageId: 'A-m3a', branchPath: ['A-m3a'] }] })
      d.seed({ id: 'a2', createdAt: T0 + 2000, refs: [{ chatId: 'A', messageId: 'A-m3b' }] })
    })
    await gridShows(tab.root, ['a2', 'a1'])
    await openInChat(tab.root, 'a1')
    await waitFor(() => expect(daemon.galleryRequestsTo('POST', /\/conversations\/A\/messages\/A-m3a\/activate$/)).toHaveLength(1))
    const row = await waitFor(() => {
      const found = messageRow(tab.root, 'A-m3a')
      if (!found) throw new Error('the hidden version A-m3a is not shown')
      return found
    })
    await waitFor(() => expect(marksItem(row, 'a1')).toBe(true))
    expect(messageRow(tab.root, 'A-m3b')).toBeNull()
    const switcher = await waitFor(() => within(row).getByTestId('chat.branch.switcher'))
    expect(normalisedText(switcher)).toContain('1/2')
  })

  it('MGGL-C-007.3 negative: open in chat on the shown version\'s item leaves the shown version unchanged', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, (d) => {
      chatWithMedia(d, 'A', 'Fox studies', T0, [
        { id: 'A-m1', role: 'user' },
        { id: 'A-m3a', media: { id: 'a1' }, variantGroup: 'g3', isActive: false },
        { id: 'A-m3b', media: { id: 'a2' }, variantGroup: 'g3', isActive: true },
      ])
      d.seed({ id: 'a1', createdAt: T0 + 1000, refs: [{ chatId: 'A', messageId: 'A-m3a', branchPath: ['A-m3a'] }] })
      d.seed({ id: 'a2', createdAt: T0 + 2000, refs: [{ chatId: 'A', messageId: 'A-m3b' }] })
    })
    await openInChat(tab.root, 'a2')
    const row = await waitFor(() => {
      const found = messageRow(tab.root, 'A-m3b')
      if (!found) throw new Error('no row for A-m3b')
      return found
    })
    await waitFor(() => expect(marksItem(row, 'a2')).toBe(true))
    expect(daemon.galleryRequestsTo('POST', /\/activate$/)).toHaveLength(0)
  })
})

describe('an item shared by a source chat and two forks', () => {
  /** S "Owl notes" with s1 on S-m2; forks F1 and F2 made at m2, in that order; F2 updated last. */
  function seedForks(d: GalleryDaemon): void {
    const plan = (chatId: string): MessagePlan[] => [{ id: `${chatId}-m1`, role: 'user' }, { id: `${chatId}-m2`, media: { id: 's1' } }, { id: `${chatId}-m3`, role: 'user' }]
    chatWithMedia(d, 'S', 'Owl notes', T0, plan('S'))
    chatWithMedia(d, 'F1', 'Owl notes fork one', T0 + 10_000, plan('F1'))
    chatWithMedia(d, 'F2', 'Owl notes fork two', T0 + 20_000, plan('F2'))
    d.seed({
      id: 's1',
      createdAt: T0 + 1000,
      refs: [{ chatId: 'S', messageId: 'S-m2' }, { chatId: 'F1', messageId: 'F1-m2' }, { chatId: 'F2', messageId: 'F2-m2' }],
    })
  }

  it('MGGL-C-006.4 MGGL-C-007.4 the item is named by the source while its origin message exists, then by the more recently updated fork, which open in chat opens', async () => {
    const scrolled = watchScrolls()
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, seedForks)
    await gridShows(tab.root, ['s1'])
    const tileChat = () => normalisedText(within(tileOf(tab.root, 's1')).getByTestId('mggl.tile.chat'))
    await waitFor(() => expect(tileChat()).toBe('Owl notes'))
    fireEvent.click(tileOf(tab.root, 's1'))
    let viewer = await findIn(tab.root, 'mggl.viewer')
    expect(normalisedText(within(viewer).getByTestId('mggl.viewer.origin'))).toContain('Owl notes')
    fireEvent.click(within(viewer).getByTestId('mggl.viewer.close'))
    const marker = placePageMarker()

    await daemon.deleteChatElsewhere('S')
    await waitFor(() => expect(tileChat()).toBe('Owl notes fork two'), { timeout: 10_000 })
    expect(daemon.galleryRequestsTo('POST', /\/gallery\/chats$/).length).toBeGreaterThan(0)
    fireEvent.click(tileOf(tab.root, 's1'))
    viewer = await findIn(tab.root, 'mggl.viewer')
    expect(normalisedText(within(viewer).getByTestId('mggl.viewer.origin'))).toContain('Owl notes fork two')
    expect(marker.isConnected).toBe(true)

    fireEvent.click(within(viewer).getByTestId('mggl.viewer.open_in_chat'))
    await findIn(tab.root, 'chat.screen', 15_000)
    const row = await waitFor(() => {
      const found = messageRow(tab.root, 'F2-m2')
      if (!found) throw new Error('no row for F2-m2')
      return found
    })
    await waitFor(() => expect(marksItem(row, 's1')).toBe(true))
    await waitFor(() => expect(scrolled.some((element) => row.contains(element) || element.contains(row))).toBe(true))
  })

  it('MGGL-C-006.4 after the older fork is updated last, a fresh gallery names it: the rule follows updated time, not fork order', async () => {
    const { daemon } = await openGalleryApp('/workspace/chat', {}, (d) => {
      seedForks(d)
      d.chats.delete('S')
      const item = d.items.get('s1')
      if (item) item.refs = item.refs.filter((ref) => ref.chatId !== 'S')
      const f1 = d.chats.get('F1')
      if (f1) f1.updatedAt = T0 + 30_000
    })
    expect(daemon.chats.has('S')).toBe(false)
    const fresh = await openTab('/workspace/media')
    await gridShows(fresh.root, ['s1'])
    await waitFor(() => expect(normalisedText(within(tileOf(fresh.root, 's1')).getByTestId('mggl.tile.chat'))).toBe('Owl notes fork one'))
  })
})
