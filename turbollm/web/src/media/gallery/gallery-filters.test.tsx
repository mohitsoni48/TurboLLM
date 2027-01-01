// The gallery narrows by type and by chat, counts what it lists, offers a way out of an empty filter, resets its
// filters when the user leaves, and lists an item shared by a fork and its source under each of them but once
// unfiltered (checks.md flow:mggl-filters, flow:mggl-shared-filter). Runs the real app at `/workspace/media` over the
// gallery daemon (plan section 2, GalleryFilters and the header; section 5, the gallery listing's `type` and `chat`
// and the chat filter options, SF-15).
import { closeGalleryApp, findIn, gridShows, openGalleryApp, textOf } from '../../test/mggl-app'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GalleryDaemon } from '../../test/mggl-gallery-daemon'
import { galleryText, normalisedText } from '../../test/mggl-spec'
import { seedChatsAB, seedInOrder, T0 } from '../../test/mggl-scenes'

vi.setConfig({ testTimeout: 30_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

function seedFilterScene(d: GalleryDaemon): void {
  seedChatsAB(d)
  seedInOrder(d, [
    { id: 'a1', chat: 'A' },
    { id: 'a2', type: 'video', chat: 'A' },
    { id: 'b1', chat: 'B' },
    { id: 'b2', type: 'video', chat: 'B' },
    { id: 'p1', api: true },
  ])
}

/** Picks the chat option titled `title` under the chat filter (a native select or a menu in a portal alike). */
async function pickChat(root: HTMLElement, title: string): Promise<void> {
  const filter = await findIn(root, 'mggl.filter.chat')
  await userEvent.setup().click(filter)
  const option = await waitFor(() => {
    const found = screen.getAllByTestId('mggl.filter.chat.option').find((element) => normalisedText(element) === title)
    if (!found) throw new Error(`no chat option "${title}"`)
    return found
  })
  if (option instanceof HTMLOptionElement) {
    fireEvent.change(option.closest('select') as HTMLSelectElement, { target: { value: option.value } })
    return
  }
  await userEvent.setup().click(option)
}

/** Opens the chat filter and returns its list entry `testId`; a themed list exists only while open (MGGL-C-064). */
async function openChatOption(root: HTMLElement, testId: string): Promise<HTMLElement> {
  await userEvent.setup().click(await findIn(root, 'mggl.filter.chat'))
  return screen.findByTestId(testId)
}

function isSelected(element: Element): boolean {
  return (
    element.getAttribute('aria-pressed') === 'true' ||
    element.getAttribute('aria-checked') === 'true' ||
    element.getAttribute('aria-selected') === 'true' ||
    (element instanceof HTMLInputElement && element.checked) ||
    (element instanceof HTMLOptionElement && element.selected)
  )
}

describe('type and chat filters', () => {
  it('MGGL-C-002.1 filtering to videos lists only video items', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, seedFilterScene)
    await gridShows(tab.root, ['p1', 'b2', 'b1', 'a2', 'a1'])
    fireEvent.click(await findIn(tab.root, 'mggl.filter.type.videos'))
    await gridShows(tab.root, ['b2', 'a2'])
    expect(daemon.galleryRequestsTo('GET', /\/gallery\/items$/).some((r) => r.query.get('type') === 'video')).toBe(true)
  })

  it('MGGL-C-002.2 filtering to one chat lists only that chat\'s items, never an API item', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, seedFilterScene)
    await gridShows(tab.root, ['p1', 'b2', 'b1', 'a2', 'a1'])
    await pickChat(tab.root, 'Fox studies')
    await gridShows(tab.root, ['a2', 'a1'])
    expect(daemon.galleryRequestsTo('GET', /\/gallery\/items$/).some((r) => r.query.get('chat') === 'A')).toBe(true)
  })

  it('MGGL-C-002.3 filtering to images and one chat lists only that chat\'s images, and the count equals the tiles shown', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, seedFilterScene)
    await gridShows(tab.root, ['p1', 'b2', 'b1', 'a2', 'a1'])
    fireEvent.click(await findIn(tab.root, 'mggl.filter.type.images'))
    await pickChat(tab.root, 'Trip ideas')
    await gridShows(tab.root, ['b1'])
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.result_count')).toBe(galleryText('mggl.result_count', { count: 1 })))
  })

  it('MGGL-C-002.4 a filter with no match shows the no-match text, and clearing the filters lists every item again', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, seedFilterScene)
    await gridShows(tab.root, ['p1', 'b2', 'b1', 'a2', 'a1'])
    fireEvent.click(await findIn(tab.root, 'mggl.filter.type.videos'))
    await pickChat(tab.root, 'Fox studies')
    await gridShows(tab.root, ['a2'])
    await daemon.deleteElsewhere('a2')
    const noMatch = await findIn(tab.root, 'mggl.no_match')
    expect(normalisedText(noMatch)).toBe(galleryText('mggl.no_match'))
    const clear = await findIn(tab.root, 'mggl.clear_filters')
    expect(normalisedText(clear)).toBe(galleryText('mggl.clear_filters'))
    fireEvent.click(clear)
    await gridShows(tab.root, ['p1', 'b2', 'b1', 'a1'])
    expect(within(tab.root).queryByTestId('mggl.no_match')).toBeNull()
  })

  it('MGGL-C-002.4 leaving the gallery and returning resets both filters (the spec\'s assumption)', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, seedFilterScene)
    await gridShows(tab.root, ['p1', 'b2', 'b1', 'a2', 'a1'])
    fireEvent.click(await findIn(tab.root, 'mggl.filter.type.videos'))
    await pickChat(tab.root, 'Fox studies')
    await gridShows(tab.root, ['a2'])
    await tab.navigateTo('/workspace/chat')
    await tab.navigateTo('/workspace/media')
    await gridShows(tab.root, ['p1', 'b2', 'b1', 'a2', 'a1'])
    expect(isSelected(await findIn(tab.root, 'mggl.filter.type.all'))).toBe(true)
    expect(isSelected(await openChatOption(tab.root, 'mggl.filter.chat.all'))).toBe(true)
  })

  it('MGGL-C-002.2 the chat filter offers only chats with a listed item, most recently updated first (SF-15)', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedFilterScene(d)
      d.addChat('E', 'Empty chat', T0 + 5000)
    })
    await gridShows(tab.root, ['p1', 'b2', 'b1', 'a2', 'a1'])
    await userEvent.setup().click(await findIn(tab.root, 'mggl.filter.chat'))
    await waitFor(() => expect(screen.getAllByTestId('mggl.filter.chat.option').map(normalisedText)).toEqual(['Trip ideas', 'Fox studies']))
  })
})

describe('a fork shares items with its source', () => {
  /** Chat S "Owl notes" with s1 on m2 and s2 on m4; fork F made at m4 shares both; f1 made in F on m6; chat B with b1. */
  function seedSharedScene(d: GalleryDaemon): void {
    d.addChat('S', 'Owl notes', T0)
    d.addChat('F', 'Owl notes (fork)', T0 + 2000)
    d.addChat('B', 'Trip ideas', T0 + 1000)
    d.seed({ id: 's1', type: 'image', createdAt: T0 + 10_000, refs: [{ chatId: 'S', messageId: 'S-m2' }, { chatId: 'F', messageId: 'F-m2' }] })
    d.seed({ id: 's2', type: 'video', createdAt: T0 + 11_000, refs: [{ chatId: 'S', messageId: 'S-m4' }, { chatId: 'F', messageId: 'F-m4' }] })
    d.seed({ id: 'f1', type: 'image', createdAt: T0 + 12_000, refs: [{ chatId: 'F', messageId: 'F-m6' }] })
    d.seed({ id: 'b1', type: 'image', createdAt: T0 + 13_000, refs: [{ chatId: 'B', messageId: 'B-m2' }] })
  }

  it('MGGL-C-002.5 filtering to the source lists both shared items, to the fork lists them with its own, and unfiltered lists each once', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, seedSharedScene)
    await gridShows(tab.root, ['b1', 'f1', 's2', 's1'])
    await pickChat(tab.root, 'Owl notes')
    await gridShows(tab.root, ['s2', 's1'])
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.result_count')).toBe(galleryText('mggl.result_count', { count: 2 })))
    await pickChat(tab.root, 'Owl notes (fork)')
    await gridShows(tab.root, ['f1', 's2', 's1'])
    await waitFor(async () => expect(await textOf(tab.root, 'mggl.result_count')).toBe(galleryText('mggl.result_count', { count: 3 })))
    fireEvent.click(await findIn(tab.root, 'mggl.filter.type.videos'))
    await gridShows(tab.root, ['s2'])
  })
})
