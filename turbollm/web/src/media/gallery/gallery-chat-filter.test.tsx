// The chat filter is the app's own styled select, operable by keyboard and announced with its value (checks.md
// a11y:mggl-chat-filter-keyboard, MGGL-C-064.4); its look and line-up run in a real browser
// (e2e/mggl/mggl-chat-filter.e2e.ts). Also the owner's fix-now bug SB-3 (seam plan, Suspected bugs): when the chosen
// chat is deleted, the filter resets to All chats and every item is listed. Runs the real app over the gallery daemon
// (plan section 2.3: ChatFilterSelect on the Radix dropdown menu, `mggl.filter.chat.list`).
import { closeGalleryApp, findIn, gridShows, openGalleryApp } from '../../test/mggl-app'
import { fireEvent, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { tabUntilFocused } from '../../test/mgen-a11y'
import { accessibleNameOf } from '../../test/mggl-a11y'
import type { GalleryDaemon } from '../../test/mggl-gallery-daemon'
import { galleryText, normalisedText } from '../../test/mggl-spec'
import { seedChatsAB, seedInOrder } from '../../test/mggl-scenes'

vi.setConfig({ testTimeout: 40_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

const ITEMS_OF: Record<string, string[]> = { 'Fox studies': ['a1'], 'Trip ideas': ['b2', 'b1'] }

function seedKeyboardScene(d: GalleryDaemon): void {
  seedChatsAB(d)
  seedInOrder(d, [
    { id: 'a1', chat: 'A' },
    { id: 'b1', chat: 'B' },
    { id: 'b2', chat: 'B' },
  ])
}

const listOpen = () => document.body.querySelector('[data-testid="mggl.filter.chat.list"]') !== null

describe('a11y:mggl-chat-filter-keyboard', () => {
  it('MGGL-C-064.4 the chat filter opens with Enter, moves with arrows, chooses with Enter, keeps focus, is named with its value, and narrows the list', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, seedKeyboardScene)
    await gridShows(tab.root, ['b2', 'b1', 'a1'])
    const user = userEvent.setup()
    const trigger = await findIn(tab.root, 'mggl.filter.chat')
    await tabUntilFocused(user, trigger)
    const closedName = accessibleNameOf(trigger)
    expect(closedName).toContain(galleryText('mggl.filter.chat'))
    expect(closedName).toContain(galleryText('mggl.filter.chat_all'))
    await user.keyboard('{Enter}')
    const list = await findIn(tab.root, 'mggl.filter.chat.list')
    expect(within(list).getAllByTestId('mggl.filter.chat.option').map(normalisedText)).toEqual(['Trip ideas', 'Fox studies'])
    await user.keyboard('{ArrowDown}{ArrowDown}')
    const focusedTitle = normalisedText(document.activeElement)
    expect(Object.keys(ITEMS_OF)).toContain(focusedTitle)
    await user.keyboard('{Enter}')
    await waitFor(() => expect(listOpen()).toBe(false))
    expect(document.activeElement).toBe(await findIn(tab.root, 'mggl.filter.chat'))
    expect(accessibleNameOf(await findIn(tab.root, 'mggl.filter.chat'))).toContain(focusedTitle)
    await gridShows(tab.root, ITEMS_OF[focusedTitle])
  })

  it('MGGL-C-064.4 negative: Escape in the open list closes it without changing the filter', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, seedKeyboardScene)
    await gridShows(tab.root, ['b2', 'b1', 'a1'])
    const user = userEvent.setup()
    await tabUntilFocused(user, await findIn(tab.root, 'mggl.filter.chat'))
    await user.keyboard('{Enter}')
    await findIn(tab.root, 'mggl.filter.chat.list')
    await user.keyboard('{ArrowDown}{Escape}')
    await waitFor(() => expect(listOpen()).toBe(false))
    expect(document.activeElement).toBe(await findIn(tab.root, 'mggl.filter.chat'))
    expect(accessibleNameOf(await findIn(tab.root, 'mggl.filter.chat'))).toContain(galleryText('mggl.filter.chat_all'))
    await gridShows(tab.root, ['b2', 'b1', 'a1'])
  })
})

describe('SB-3 the chosen chat is deleted', () => {
  it('MGGL-C-002.2 MGGL-C-064.4 SB-3 deleting the chosen chat resets the filter to All chats and lists every remaining item', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedKeyboardScene(d)
      seedInOrder(d, [{ id: 'p1', api: true }], Date.UTC(2026, 11, 2))
    })
    await gridShows(tab.root, ['p1', 'b2', 'b1', 'a1'])
    const user = userEvent.setup()
    await user.click(await findIn(tab.root, 'mggl.filter.chat'))
    const tripIdeas = await waitFor(() => {
      const found = [...document.body.querySelectorAll('[data-testid="mggl.filter.chat.option"]')].find((option) => normalisedText(option) === 'Trip ideas')
      if (!found) throw new Error('no Trip ideas option')
      return found as HTMLElement
    })
    if (tripIdeas instanceof HTMLOptionElement) fireEvent.change(tripIdeas.closest('select') as HTMLSelectElement, { target: { value: tripIdeas.value } })
    else await user.click(tripIdeas)
    await gridShows(tab.root, ['b2', 'b1'])
    await daemon.deleteChatElsewhere('B')
    await gridShows(tab.root, ['p1', 'a1'])
    expect(tab.root.querySelector('[data-testid="mggl.no_match"]')).toBeNull()
    expect(accessibleNameOf(await findIn(tab.root, 'mggl.filter.chat'))).toContain(galleryText('mggl.filter.chat_all'))
    expect(tab.root.querySelector('[data-testid="mggl.result_count"]')?.textContent ?? '').toBe('')
  })
})
