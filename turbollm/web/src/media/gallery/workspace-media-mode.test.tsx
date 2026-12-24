// The gallery's own place in the workspace: Media in the one work row of the mode control beside Chat and Code, with
// text classification as a row below (MGGL-W-001.6, .9; the MGGL-W-001.4 tests of a full-width Media row are retired
// at revision 26), its addresses opening the gallery or the viewer directly, back from the viewer returning to
// the opened tile, and Media hidden and redirected while a text classification model has taken the workspace over
// (checks.md flow:mggl-web-routes, flow:mggl-web-mode-row, flow:mggl-web-takeover). Runs the real app over the
// gallery daemon (plan section 2, R3: the shared `workspaceModeOf` with its `media` mode; App.tsx's media routes and
// jev-mode.ts's WORK_PATHS).
import { closeGalleryApp, findIn, gridScrollTop, gridShows, inViewport, openGalleryApp, scrollGridTo, tileOf } from '../../test/mggl-app'
import { fireEvent, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { galleryText, normalisedText } from '../../test/mggl-spec'
import { seedBulk, seedChatsAB, seedInOrder } from '../../test/mggl-scenes'

vi.setConfig({ testTimeout: 40_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

const MEDIA = galleryText('mggl.title')

function modeControl(root: HTMLElement): HTMLElement {
  return within(root).getByRole('group', { name: 'Workspace mode' })
}

/** The rows of the mode control, each as the labels it holds. */
function modeRows(root: HTMLElement): string[][] {
  return [...modeControl(root).children].map((row) => [...row.querySelectorAll('a, span[aria-current]')].map((segment) => normalisedText(segment)))
}

const JEV_LOADED = {
  textClassification: { key: 'jev-key', name: 'nli', runtime: 'vllm', state: 'running', slot: 'primary', labels: [] },
  jev: null,
  laya: null,
}
const LIBRARY_LAYA = { key: 'laya-key', name: 'laya', loaded: false, laya: { checkpoints: ['english'] } }
const LIBRARY_JEV = { key: 'jev-key', name: 'nli', loaded: true, jev: { labels: [] } }

describe('the gallery addresses', () => {
  it('MGGL-W-001.1 opening /workspace/media in a new tab shows the gallery and the mode control marks Media', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedInOrder(d, [{ id: 'i1' }])
    })
    await findIn(tab.root, 'mggl.screen')
    await waitFor(() => {
      const current = modeControl(tab.root).querySelector('[aria-current="page"]')
      expect(normalisedText(current)).toBe(MEDIA)
    })
    expect(within(modeControl(tab.root)).getByText('Chat').closest('[aria-current="page"]')).toBeNull()
  })

  it('MGGL-W-001.2 opening /workspace/media/<id> shows that item in the viewer; for a deleted item it shows the deleted text', async () => {
    const live = await openGalleryApp('/workspace/media/i1', {}, (d) => {
      seedChatsAB(d)
      seedInOrder(d, [{ id: 'i1', fields: { prompt: 'a red fox' } }])
    })
    const viewer = await findIn(live.tab.root, 'mggl.viewer')
    expect(normalisedText(within(viewer).getByTestId('mggl.viewer.prompt'))).toContain('a red fox')
    closeGalleryApp()
    const gone = await openGalleryApp('/workspace/media/gone1', {}, (d) => {
      seedChatsAB(d)
      seedInOrder(d, [{ id: 'gone1', fields: { deleted: true } }])
    })
    const deletedViewer = await findIn(gone.tab.root, 'mggl.viewer')
    await waitFor(() => expect(normalisedText(within(deletedViewer).getByTestId('mggl.viewer.error'))).toBe(galleryText('mgen.media.deleted')))
  })

  it('MGGL-W-001.3 back from the viewer returns to the grid scrolled to the tile that was opened', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedChatsAB(d)
      seedBulk(d, 120)
    })
    await waitFor(() => tileOf(tab.root, 'm0120'))
    await scrollGridTo(tab.root, 2000)
    const opened = await waitFor(() => tileOf(tab.root, 'm0060'))
    // The first scroll was clamped to the first page's height; with page 2 in, the same scroll puts m0060's row at the
    // top of the visible area (SPEC-FEEDBACK gallery SF-52).
    await scrollGridTo(tab.root, 2000)
    expect(inViewport(opened)).toBe(true)
    const top = gridScrollTop(tab.root)
    fireEvent.click(opened)
    await findIn(tab.root, 'mggl.viewer')
    expect(tab.location()).toBe('/workspace/media/m0060')
    await tab.back()
    await waitFor(() => expect(tab.location()).toBe('/workspace/media'))
    await waitFor(() => expect(tab.root.querySelector('[data-testid="mggl.viewer"]')).toBeNull())
    await waitFor(() => expect(inViewport(tileOf(tab.root, 'm0060'))).toBe(true))
    expect(gridScrollTop(tab.root)).toBe(top)
  })
})

describe('Media in the work row of the mode control', () => {
  const ids = (row: Element) => [...row.querySelectorAll('[data-testid]')].map((segment) => segment.getAttribute('data-testid'))

  it('MGGL-W-001.6 Chat, Code and Media sit in one row of the mode control, in that order', async () => {
    const { tab } = await openGalleryApp('/workspace/chat', {}, seedChatsAB)
    const control = await findIn(tab.root, 'workspace.mode.control')
    await waitFor(() => expect(within(control).getAllByTestId('workspace.mode.row')).toHaveLength(1))
    const [row] = within(control).getAllByTestId('workspace.mode.row')
    expect(ids(row).filter((id) => id !== null && id !== 'workspace.mode.row')).toEqual(['workspace.mode.chat', 'workspace.mode.code', 'mggl.nav.entry'])
    expect(normalisedText(within(row).getByTestId('mggl.nav.entry'))).toBe(MEDIA)
  })

  it('MGGL-W-001.9 with a text classification model in the library it is a row of its own below the Chat, Code and Media row', async () => {
    const { tab } = await openGalleryApp('/workspace/chat', { extraModels: [LIBRARY_LAYA] }, seedChatsAB)
    const control = await findIn(tab.root, 'workspace.mode.control')
    await waitFor(() => expect(within(control).getAllByTestId('workspace.mode.row')).toHaveLength(2))
    const [work, below] = within(control).getAllByTestId('workspace.mode.row')
    expect(within(work).getByTestId('mggl.nav.entry')).toBeTruthy()
    expect(within(below).getByTestId('workspace.mode.text_classification')).toBeTruthy()
    expect(within(below).queryByTestId('mggl.nav.entry')).toBeNull()
  })

  it('MGGL-W-001.6 picking Media in the work row opens the gallery', async () => {
    const { tab } = await openGalleryApp('/workspace/chat', {}, (d) => {
      seedChatsAB(d)
      seedInOrder(d, [{ id: 'i1' }])
    })
    fireEvent.click(await findIn(tab.root, 'mggl.nav.entry'))
    await findIn(tab.root, 'mggl.screen')
    await gridShows(tab.root, ['i1'])
    expect(tab.location()).toBe('/workspace/media')
  })

  it('MGGL-W-001.5 while a text classification model has taken the workspace over there is no Media entry, and /workspace/media lands where a chat address does', async () => {
    const takeover = { statusExtra: JEV_LOADED, extraModels: [LIBRARY_JEV] }
    // Control: without the takeover the same scene shows the Media entry, so its absence below is the takeover's doing.
    const control = await openGalleryApp('/workspace/chat/A', {}, seedChatsAB)
    await waitFor(() => expect(modeRows(control.tab.root).flat()).toContain(MEDIA))
    closeGalleryApp()
    const chat = await openGalleryApp('/workspace/chat/A', takeover, seedChatsAB)
    await waitFor(() => expect(chat.tab.location()).not.toBe('/workspace/chat/A'))
    const chatLanding = chat.tab.location().split('?')[0]
    closeGalleryApp()
    const { tab } = await openGalleryApp('/workspace/media', takeover, (d) => {
      seedChatsAB(d)
      seedInOrder(d, [{ id: 'i1' }])
    })
    await waitFor(() => expect(tab.location().split('?')[0]).toBe(chatLanding))
    expect(tab.root.querySelector('[data-testid="mggl.screen"]')).toBeNull()
    await waitFor(() => expect(modeRows(tab.root).flat()).not.toContain(MEDIA))
    expect(within(tab.root).queryByRole('link', { name: new RegExp(`^${MEDIA}$`) })).toBeNull()
  })
})
