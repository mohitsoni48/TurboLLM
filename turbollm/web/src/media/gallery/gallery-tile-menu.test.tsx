// A tile's menu button is labelled, reachable by keyboard from its tile, and opens Download, Open in chat and Delete
// (checks.md a11y:mggl-tile-menu, MGGL-C-065.5; owner decision SF-2: the button is named "More actions for {title}",
// key `mggl.tile.menu_label`). Also the owner's fix-now bug SB-2 (seam plan, Suspected bugs): a tile never renders a
// thumbnail address it has already revoked. Runs the real app over the gallery daemon (plan section 2: TileMenu,
// GalleryTile, useThumbnail.ts). The tile's shape, the button's place and its contrast run in a real browser
// (e2e/mggl/mggl-tile.e2e.ts).
import { closeGalleryApp, findIn, gridShows, openGalleryApp, scrollGridTo, tileOf } from '../../test/mggl-app'
import { waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { tabUntilFocused } from '../../test/mgen-a11y'
import { accessibleNameOf } from '../../test/mggl-a11y'
import { galleryText, normalisedText } from '../../test/mggl-spec'
import { seedBulk, seedChatsAB, seedInOrder } from '../../test/mggl-scenes'

vi.setConfig({ testTimeout: 40_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

/** SF-2 (owner decision, not yet in common.md's Strings table): the menu button's name. */
const MENU_LABEL_PREFIX = 'More actions for '

const menuList = () => document.body.querySelector<HTMLElement>('[data-testid="mggl.tile.menu.list"]')

async function focusMenuButton(root: HTMLElement, mediaId: string) {
  const user = userEvent.setup()
  const tile = tileOf(root, mediaId)
  await tabUntilFocused(user, tile)
  await user.tab()
  const button = within(tile).getByTestId('mggl.tile.menu')
  expect(document.activeElement).toBe(button)
  return { user, button }
}

describe('a11y:mggl-tile-menu', () => {
  it('MGGL-C-065.5 from a focused tile Tab reaches its labelled menu button, Enter opens Download, Open in chat and Delete, and Escape returns focus', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedInOrder(d, [{ id: 'a1', chat: 'A', fields: { prompt: 'a red fox' } }])
    })
    await gridShows(tab.root, ['a1'])
    const { user, button } = await focusMenuButton(tab.root, 'a1')
    expect(button.getAttribute('aria-hidden')).not.toBe('true')
    const name = accessibleNameOf(button)
    expect(name.startsWith(MENU_LABEL_PREFIX)).toBe(true)
    expect(name.length).toBeGreaterThan(MENU_LABEL_PREFIX.length)
    expect(button.getAttribute('aria-haspopup')).toBe('menu')
    await user.keyboard('{Enter}')
    const list = await findIn(tab.root, 'mggl.tile.menu.list')
    expect(within(list).getAllByRole('menuitem').map(normalisedText)).toEqual([
      galleryText('mggl.action.download'),
      galleryText('mggl.action.open_in_chat'),
      galleryText('mggl.action.delete'),
    ])
    await user.keyboard('{Escape}')
    await waitFor(() => expect(menuList()).toBeNull())
    expect(document.activeElement).toBe(button)
  })

  it('MGGL-C-065.5 Enter on Download from the keyboard starts the same download as the viewer', async () => {
    const { tab, savedLinks } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedInOrder(d, [{ id: 'a1', chat: 'A' }])
    })
    await gridShows(tab.root, ['a1'])
    const { user } = await focusMenuButton(tab.root, 'a1')
    await user.keyboard('{Enter}')
    await findIn(tab.root, 'mggl.tile.menu.list')
    await waitFor(() => expect(normalisedText(document.activeElement)).toBe(galleryText('mggl.action.download')))
    await user.keyboard('{Enter}')
    await waitFor(() => expect(savedLinks).toHaveLength(1))
    expect(savedLinks[0].href).toMatch(/^\/api\/v1\/media-transfer\/tok-/)
  })
})

describe('SB-2 revoked thumbnails', () => {
  it('MGGL-C-003.1 MGGL-C-065.1 SB-2 a tile scrolled out of the prefetch window and back never renders a revoked thumbnail address', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedBulk(d, 120)
    })
    await waitFor(() => tileOf(tab.root, 'm0120'))
    const revoked = new Set<string>()
    const revoke = vi.mocked(URL.revokeObjectURL)
    revoke.mockImplementation((url: string) => {
      revoked.add(url)
    })
    const rendered: string[] = []
    const watch = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        const images = mutation.type === 'attributes' ? [mutation.target] : [...mutation.addedNodes].flatMap((node) => (node instanceof Element ? [node, ...node.querySelectorAll('img')] : []))
        for (const image of images) {
          if (image instanceof HTMLImageElement && image.matches('[data-testid="mggl.tile.thumb"]') && revoked.has(image.getAttribute('src') ?? '')) {
            rendered.push(image.getAttribute('src') ?? '')
          }
        }
      }
    })
    watch.observe(tab.root, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] })
    const firstThumb = () => tileOf(tab.root, 'm0120').querySelector('[data-testid="mggl.tile.thumb"]')
    await waitFor(() => expect(firstThumb()).not.toBeNull())
    await scrollGridTo(tab.root, 3200)
    await waitFor(() => expect(firstThumb()).toBeNull())
    expect(revoked.size).toBeGreaterThan(0)
    await scrollGridTo(tab.root, 0)
    await waitFor(() => expect(firstThumb()).not.toBeNull())
    await waitFor(() => expect(revoked.has(firstThumb()?.getAttribute('src') ?? '')).toBe(false))
    watch.disconnect()
    expect(rendered, 'revoked blob addresses rendered by a tile').toEqual([])
  })
})
