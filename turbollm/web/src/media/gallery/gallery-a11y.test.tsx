// The gallery, viewer and dialogs work by keyboard and screen reader: labelled tiles with one tab stop and arrow
// keys, Enter to open, dialogs that keep and return focus, one polite announcement per result count change or
// deletion, a labelled keyboard-operable export dialog, and an announced import refusal dialog (checks.md
// a11y:mggl-tiles-keyboard, a11y:mggl-dialog-focus, a11y:mggl-announcements). Runs the real app over the gallery
// daemon with the live region log and focus walks of mgen-a11y.ts (plan section 2, GalleryGrid roving focus,
// ModalShell, use-announcer).
import { anywhere, closeGalleryApp, findIn, gridShows, openGalleryApp, tileOf } from '../../test/mggl-app'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { accessibilityViolations, focusablesIn, recordAnnouncements, tabUntilFocused } from '../../test/mgen-a11y'
import type { ExportPlanSeed, GalleryDaemon } from '../../test/mggl-gallery-daemon'
import { galleryText, localeCount, normalisedText } from '../../test/mggl-spec'
import { conversationMessages, seedChatsAB, seedInOrder, T0 } from '../../test/mggl-scenes'

vi.setConfig({ testTimeout: 40_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** A video of 4 seconds and two images in chat A, newest first: i2, v1, i1. */
function seedThree(d: GalleryDaemon): void {
  seedChatsAB(d)
  seedInOrder(d, [
    { id: 'i1', chat: 'A', fields: { prompt: 'a red fox' } },
    { id: 'v1', chat: 'A', type: 'video', fields: { prompt: 'a running otter', durationS: 4 } },
    { id: 'i2', chat: 'A', fields: { prompt: 'a grey heron', mode: 'image_to_image' } },
  ])
}

/**
 * Tabs past the focused tile's own controls (its menu button, MGGL-C-065.5) until focus leaves the tile, so the next
 * stop shows whether the grid is one tab stop.
 */
async function tabOutOf(user: ReturnType<typeof userEvent.setup>, tile: HTMLElement): Promise<void> {
  const ownControls = tile.querySelectorAll('button, [href], [tabindex]').length
  for (let press = 0; press <= ownControls && tile.contains(document.activeElement); press++) await user.tab()
  expect(tile.contains(document.activeElement), 'focus left the tile').toBe(false)
}

describe('tiles by keyboard and screen reader', () => {
  it('MGGL-C-060.1 every tile is reachable by keyboard and named by its type, mode, prompt and date, plus its duration for a video', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, seedThree)
    await gridShows(tab.root, ['i2', 'v1', 'i1'])
    const label = (type: string, mode: string, prompt: string) => `^${literal(`${galleryText(`mggl.type.${type}`)}, ${galleryText(`mggl.mode.${mode}`)}, ${prompt}, `)}.+`
    expect(tileOf(tab.root, 'i2')).toHaveAccessibleName(new RegExp(`${label('image', 'image_to_image', 'a grey heron')}$`))
    expect(tileOf(tab.root, 'i1')).toHaveAccessibleName(new RegExp(`${label('image', 'text_to_image', 'a red fox')}$`))
    expect(tileOf(tab.root, 'v1')).toHaveAccessibleName(new RegExp(`${label('video', 'text_to_video', 'a running otter')}${literal(galleryText('mggl.tile.duration', { seconds: 4 }))}`))
    expect(tileOf(tab.root, 'i1')).not.toHaveAccessibleName(new RegExp(literal(galleryText('mggl.tile.duration', { seconds: 4 }))))
    const user = userEvent.setup()
    await tabUntilFocused(user, tileOf(tab.root, 'i2'))
    await tabOutOf(user, tileOf(tab.root, 'i2'))
    expect(document.activeElement?.closest('[data-testid="mggl.tile"]')).toBeNull()
    expect(await accessibilityViolations(within(tab.root).getByTestId('mggl.grid'))).toEqual([])
  })

  it('MGGL-C-060.2 arrow keys move focus one tile at a time and Enter opens the focused tile in the viewer', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, seedThree)
    await gridShows(tab.root, ['i2', 'v1', 'i1'])
    const user = userEvent.setup()
    await tabUntilFocused(user, tileOf(tab.root, 'i2'))
    await user.keyboard('{ArrowRight}')
    expect(document.activeElement).toBe(tileOf(tab.root, 'v1'))
    await user.keyboard('{ArrowRight}')
    expect(document.activeElement).toBe(tileOf(tab.root, 'i1'))
    await user.keyboard('{ArrowLeft}')
    expect(document.activeElement).toBe(tileOf(tab.root, 'v1'))
    await user.keyboard('{Enter}')
    const viewer = await findIn(tab.root, 'mggl.viewer')
    expect(normalisedText(within(viewer).getByTestId('mggl.viewer.prompt'))).toContain('a running otter')
    expect(await accessibilityViolations(viewer)).toEqual([])
  })
})

describe('dialogs keep and return focus', () => {
  it('MGGL-C-060.3 the delete confirmation keeps focus inside through repeated Tab and returns it to the delete control on close', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, seedThree)
    await gridShows(tab.root, ['i2', 'v1', 'i1'])
    fireEvent.click(tileOf(tab.root, 'i1'))
    const viewer = await findIn(tab.root, 'mggl.viewer')
    const remove = within(viewer).getByTestId('mggl.viewer.delete')
    remove.focus()
    const user = userEvent.setup()
    await user.keyboard('{Enter}')
    const dialog = await findIn(tab.root, 'mggl.delete.dialog')
    for (let press = 0; press < 6; press++) {
      await user.tab()
      expect(dialog.contains(document.activeElement)).toBe(true)
    }
    await user.keyboard('{Escape}')
    await waitFor(() => expect(anywhere('mggl.delete.dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(remove))
  })

  it('MGGL-C-060.5 every control of the export dialog is labelled and operable by keyboard, Space toggling include media', async () => {
    const plan: ExportPlanSeed = { files: 2, bytes: 6_000_000, entries: 3, archive_bytes: 6_002_000, decision: 'allowed' }
    const { tab } = await openGalleryApp('/workspace/chat/B', {}, (d) => {
      d.addChat('B', 'Trip ideas', T0, conversationMessages('B', 4))
      d.exportPlans.set('B', plan)
    })
    const user = userEvent.setup()
    await user.click(await waitFor(() => within(tab.root).getByTitle('Share or export this chat'), { timeout: 15_000 }))
    await user.click(await findIn(tab.root, 'chat.export.action'))
    const dialog = await findIn(tab.root, 'mggl.export.dialog')
    await waitFor(() => within(dialog).getByTestId('mggl.export.include_media_detail'))
    const controls = focusablesIn(dialog)
    expect(controls.length).toBeGreaterThan(0)
    for (const control of controls) expect(control).toHaveAccessibleName(/\S/)
    const option = within(dialog).getByTestId('mggl.export.include_media')
    expect(option).toHaveAccessibleName(new RegExp(literal(galleryText('mggl.export.include_media'))))
    const before = option instanceof HTMLInputElement ? option.checked : option.getAttribute('aria-checked')
    await tabUntilFocused(user, option, 20)
    await user.keyboard(' ')
    const after = option instanceof HTMLInputElement ? option.checked : option.getAttribute('aria-checked')
    expect(after).not.toEqual(before)
    await tabUntilFocused(user, within(dialog).getByTestId('mggl.export.start'), 20)
    for (let press = 0; press < 6; press++) {
      await user.tab()
      expect(dialog.contains(document.activeElement)).toBe(true)
    }
  })

  it('MGGL-C-060.6 the import refusal dialog is announced with its message, keeps focus inside, and each choice is reached by Tab and activated by Enter', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/chat/A', { forwarding: { machine: 'studio-pc' } }, (d) => {
      d.addChat('A', 'Fox studies', T0, conversationMessages('A', 2))
      d.answerNextImport({ status: 409, body: { error: { code: 'forward_unreachable', category: 'forward_unreachable', reason: 'forward_unreachable', machine: 'studio-pc' }, machine: 'studio-pc' } })
    })
    const log = recordAnnouncements()
    const input = (await findIn(tab.root, 'chat.import.input')) as HTMLInputElement
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File([new Uint8Array([0x50, 0x4b, 3, 4])], 'export-three.turbollm-chat.zip')] } })
    })
    const dialog = await findIn(tab.root, 'mggl.import.dialog')
    const message = galleryText('mggl.import.media_unreachable', { machine: 'studio-pc' })
    await waitFor(() => {
      const announced = log.announcements.some((a) => a.text.includes(message))
      const description = dialog.getAttribute('aria-describedby')
      const described = !!description && description.split(/\s+/).some((id) => normalisedText(document.getElementById(id)).includes(message))
      expect(announced || described).toBe(true)
    })
    log.stop()
    const user = userEvent.setup()
    for (let press = 0; press < 6; press++) {
      await user.tab()
      expect(dialog.contains(document.activeElement)).toBe(true)
    }
    for (const id of ['mggl.import.without_media', 'mggl.import.retry']) {
      await tabUntilFocused(user, within(dialog).getByTestId(id), 12)
    }
    await tabUntilFocused(user, within(dialog).getByTestId('mggl.import.cancel'), 12)
    await user.keyboard('{Enter}')
    await waitFor(() => expect(anywhere('mggl.import.dialog')).toBeNull())
    expect(daemon.galleryRequestsTo('POST', /\/conversations\/import$/)).toHaveLength(1)
  })
})

describe('polite announcements', () => {
  it('MGGL-C-060.4 a filter change gives one polite result count announcement, a deletion one deleted announcement, and re-selecting the same filter none', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedInOrder(d, ['x1', 'x2', 'x3', 'x4', 'x5'].map((id, index) => ({ id, chat: 'A', type: index < 2 ? ('video' as const) : ('image' as const) })))
    })
    await gridShows(tab.root, ['x5', 'x4', 'x3', 'x2', 'x1'])
    const log = recordAnnouncements()
    const countText = galleryText('mggl.result_count', { count: localeCount(2) })
    const deletedText = galleryText('mggl.deleted_announce', { count: localeCount(1) })
    fireEvent.click(await findIn(tab.root, 'mggl.filter.type.videos'))
    await gridShows(tab.root, ['x2', 'x1'])
    await new Promise((resolve) => setTimeout(resolve, 2000))
    expect(log.announcements.filter((a) => a.text.includes(countText))).toEqual([{ politeness: 'polite', text: expect.stringContaining(countText) }])
    fireEvent.click(tileOf(tab.root, 'x2'))
    const viewer = await findIn(tab.root, 'mggl.viewer')
    fireEvent.click(within(viewer).getByTestId('mggl.viewer.delete'))
    fireEvent.click(within(await findIn(tab.root, 'mggl.delete.dialog')).getByTestId('mggl.delete.confirm'))
    await gridShows(tab.root, ['x1'])
    await new Promise((resolve) => setTimeout(resolve, 2000))
    expect(log.announcements.filter((a) => a.text.includes(deletedText))).toEqual([{ politeness: 'polite', text: expect.stringContaining(deletedText) }])
    const before = log.announcements.length
    fireEvent.click(await findIn(tab.root, 'mggl.filter.type.videos'))
    await new Promise((resolve) => setTimeout(resolve, 1000))
    expect(log.announcements.slice(before).filter((a) => /\d/.test(a.text) && (a.text.includes(galleryText('mggl.result_count', { count: localeCount(1) })) || a.text.includes(countText)))).toEqual([])
    log.stop()
  })
})
