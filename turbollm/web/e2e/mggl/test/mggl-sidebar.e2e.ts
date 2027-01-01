// The workspace sidebar beside Chat and Media (checks.md flow:mggl-web-mode-row, MGGL-W-001.6 to .9;
// flow:mggl-web-list-toolbar, MGGL-W-005.1 to .4; a11y:mggl-sidebar-more, MGGL-W-005.5; MGGL-C-111): Chat, Code and
// Media in one row of equal segments with whole labels, text classification a full-width row below; the list
// toolbar keeps its search field's placeholder whole, in the same place in Chat and Media, with the buttons that do
// not fit in More actions (owner decisions SF-1 and SF-3: Media has Import, and the menu items keep the buttons'
// labels). Layouts (a) to (e): 1440 and 820 at the sidebar's narrowest and widest stops, and the drawer at 390, each in
// light and dark. Chrome over a real daemon.
import { expect, type Page, test } from '@playwright/test'
import { galleryText } from '../../../src/test/mggl-spec'
import { toolbarSplit } from '../../../src/test/mggl-layout-judges'
import { accessibilityViolations, boxOf, type Cell, cell, DRAWER_BELOW, openIn, placeholderFits, seed, sidebarAt, type SidebarStop, textFits } from './mggl-layout'

interface Layout {
  name: string
  cell: Cell
  stop: SidebarStop
}

const LAYOUTS: Layout[] = (['light', 'dark'] as const).flatMap((theme) => [
  { name: `a-${theme}`, cell: cell(`1440-${theme}`), stop: 'narrowest' as const },
  { name: `b-${theme}`, cell: cell(`1440-${theme}`), stop: 'widest' as const },
  { name: `c-${theme}`, cell: cell(`820-${theme}`), stop: 'narrowest' as const },
  { name: `d-${theme}`, cell: cell(`820-${theme}`), stop: 'widest' as const },
  { name: `e-${theme}`, cell: cell(`390-${theme}`), stop: 'narrowest' as const },
])

const TOOLBAR_CONTROLS = ['chat.sidebar.collapse', 'chat.sidebar.search', 'chat.sidebar.new', 'chat.sidebar.new_folder', 'chat.import.action', 'mggl.sidebar.more']
/** A text classification model in the library, not loaded (state 2 of flow:mggl-web-mode-row). */
const LIBRARY_CLASSIFIER = { key: 'laya-key', name: 'laya', loaded: false, laya: { checkpoints: ['english'] } }

test.beforeAll(async () => {
  await seed({ chat: 'Sidebar list', items: [{ name: 'band-1024x1024.png', type: 'image' }] })
})

/** Opens `path` in `layout` with the sidebar at its stop (or the drawer open); answers the sidebar width. */
async function openAt(page: Page, layout: Layout, path: string): Promise<number> {
  await openIn(page, layout.cell, path)
  await expect(page.getByTestId('workspace.mode.control')).toBeAttached({ timeout: 30_000 })
  const width = await sidebarAt(page, layout.cell, layout.stop)
  if (layout.cell.width >= DRAWER_BELOW) {
    await page.goto(path)
    await expect(page.getByTestId('chat.sidebar.toolbar')).toBeVisible({ timeout: 30_000 })
  }
  return width
}

/** Adds a library text classification model to the models answer, as the daemon lists one it has scanned. */
async function withClassifierInLibrary(page: Page): Promise<void> {
  await page.route('**/api/v1/models', async (route) => {
    const answer = await route.fetch()
    const body = (await answer.json()) as { models: unknown[] }
    await route.fulfill({ response: answer, json: { ...body, models: [...body.models, LIBRARY_CLASSIFIER] } })
  })
}

for (const state of ['no_classifier', 'classifier_in_library'] as const) {
  test(`MGGL-W-001.6 MGGL-W-001.7 MGGL-W-001.8 MGGL-W-001.9 MGGL-C-111 (${state}) Chat, Code and Media share one row of equal segments with whole labels in every layout`, async ({ page }) => {
    if (state === 'classifier_in_library') await withClassifierInLibrary(page)
    for (const layout of LAYOUTS) {
      await openAt(page, layout, '/workspace/chat')
      const control = page.getByTestId('workspace.mode.control')
      const rows = control.getByTestId('workspace.mode.row')
      const segments = ['workspace.mode.chat', 'workspace.mode.code', 'mggl.nav.entry'].map((id) => page.getByTestId(id))
      const boxes = await Promise.all(segments.map(boxOf))
      const workRow = await boxOf(rows.first())
      for (const box of boxes) {
        expect(Math.abs(box.y - boxes[0].y), `${layout.name} MGGL-W-001.6 one row`).toBeLessThanOrEqual(1)
        expect(Math.abs(box.y + box.height - (boxes[0].y + boxes[0].height)), `${layout.name} MGGL-W-001.6 one row`).toBeLessThanOrEqual(1)
        expect(box.y >= workRow.y - 0.5 && box.y + box.height <= workRow.y + workRow.height + 0.5, `${layout.name} inside the first workspace.mode.row`).toBe(true)
        expect(Math.abs(box.width - boxes[0].width), `${layout.name} MGGL-W-001.7 equal widths`).toBeLessThanOrEqual(1)
      }
      expect(boxes[0].x < boxes[1].x && boxes[1].x < boxes[2].x, `${layout.name} MGGL-W-001.6 Chat, Code, Media from left`).toBe(true)
      expect(Math.abs(boxes.reduce((sum, box) => sum + box.width, 0) - workRow.width), `${layout.name} MGGL-W-001.7 the segments span the row`).toBeLessThanOrEqual(2)
      for (const [index, segment] of segments.entries()) {
        expect(await textFits(segment), `${layout.name} MGGL-W-001.8 segment ${index} label whole`).toBe(true)
        expect(await segment.locator('svg').count(), `${layout.name} MGGL-W-001.8 segment ${index} icon`).toBeGreaterThan(0)
      }
      await expect(page.getByTestId('mggl.nav.entry'), `${layout.name} MGGL-W-001.8 Media's label`).toHaveText(galleryText('mggl.title'))
      if (state === 'no_classifier') {
        await expect(rows, `${layout.name} one row only`).toHaveCount(1)
        continue
      }
      await expect(rows, `${layout.name} MGGL-W-001.9 two rows`).toHaveCount(2)
      const text = await boxOf(page.getByTestId('workspace.mode.text_classification'))
      const controlBox = await boxOf(control)
      expect(Math.abs(text.y - (workRow.y + workRow.height)), `${layout.name} MGGL-W-001.9 directly below`).toBeLessThanOrEqual(1.5)
      expect(Math.abs(text.width - (controlBox.width - 2)), `${layout.name} MGGL-W-001.9 full inner width`).toBeLessThanOrEqual(1)
    }
  })
}

test('MGGL-W-005.1 MGGL-W-005.2 MGGL-W-005.3 MGGL-C-111 in every layout the search placeholder is whole and Chat\'s and Media\'s toolbars match, split as the reference splits them', async ({ page }) => {
  for (const layout of LAYOUTS) {
    const boxes: Record<string, Record<string, { x: number; width: number } | null>> = {}
    await openAt(page, layout, '/workspace/chat')
    for (const mode of ['/workspace/chat', '/workspace/media']) {
      if (mode !== '/workspace/chat') {
        await page.goto(mode)
        if (layout.cell.width < DRAWER_BELOW) await sidebarAt(page, layout.cell, layout.stop)
      }
      const search = page.getByTestId('chat.sidebar.search')
      await expect(search).toBeVisible({ timeout: 30_000 })
      expect(await placeholderFits(search), `${layout.name} ${mode} MGGL-W-005.1 placeholder whole`).toBe(true)
      boxes[mode] = {}
      for (const id of TOOLBAR_CONTROLS) {
        const control = page.getByTestId('chat.sidebar.toolbar').getByTestId(id)
        boxes[mode][id] = (await control.count()) === 0 || !(await control.isVisible()) ? null : await boxOf(control)
      }
    }
    const chat = boxes['/workspace/chat']
    const media = boxes['/workspace/media']
    for (const id of TOOLBAR_CONTROLS) {
      expect(media[id] === null, `${layout.name} MGGL-W-005.3 ${id} present in Media as in Chat`).toBe(chat[id] === null)
      if (chat[id] && media[id]) {
        expect(Math.abs(chat[id].x - media[id].x), `${layout.name} MGGL-W-005.2/.3 ${id} left edge`).toBeLessThanOrEqual(1)
        expect(Math.abs(chat[id].width - media[id].width), `${layout.name} MGGL-W-005.2/.3 ${id} width`).toBeLessThanOrEqual(1)
      }
    }
    const order = TOOLBAR_CONTROLS.filter((id) => chat[id] !== null)
    const lefts = order.map((id) => chat[id]?.x ?? 0)
    expect(lefts, `${layout.name} MGGL-W-005.3 controls in order ${order.join(', ')}`).toEqual([...lefts].sort((a, b) => a - b))
    const toolbar = await boxOf(page.getByTestId('chat.sidebar.toolbar'))
    const inner = await page.getByTestId('chat.sidebar.toolbar').evaluate((element) => {
      const style = getComputedStyle(element)
      return { width: element.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight), gap: Number.parseFloat(style.columnGap) || 0 }
    })
    const button = chat['chat.sidebar.collapse']?.width ?? 0
    const reference = toolbarSplit(inner.width, inner.gap, button, await searchMinimum(page))
    const shownIds: Record<string, string> = { collapse: 'chat.sidebar.collapse', new_chat: 'chat.sidebar.new', new_folder: 'chat.sidebar.new_folder', import: 'chat.import.action' }
    expect(
      Object.entries(shownIds).filter(([, id]) => chat[id] !== null).map(([name]) => name),
      `${layout.name} the split equals vector mggl_list_toolbar for toolbar ${toolbar.width}`,
    ).toEqual(reference.shown)
    expect(chat['mggl.sidebar.more'] !== null, `${layout.name} More actions shown exactly when something moved`).toBe(reference.more.length > 0)
  }
})

test('MGGL-W-005.4 at the narrowest sidebar New folder and Import are in More actions, with the buttons\' labels, and Import there opens the import picker', async ({ page }) => {
  const narrowest = LAYOUTS[0]
  await openAt(page, narrowest, '/workspace/media')
  const toolbar = page.getByTestId('chat.sidebar.toolbar')
  await expect(toolbar.getByTestId('chat.sidebar.new_folder')).toHaveCount(0)
  await expect(toolbar.getByTestId('chat.import.action')).toHaveCount(0)
  await page.getByTestId('mggl.sidebar.more').click()
  const menu = page.getByTestId('mggl.sidebar.more.menu')
  await expect(menu).toBeVisible()
  await expect(menu.getByTestId('chat.sidebar.new_folder')).toBeVisible()
  await expect(menu.getByTestId('chat.import.action')).toBeVisible()
  const chooser = page.waitForEvent('filechooser')
  await menu.getByTestId('chat.import.action').click()
  const accepted = ((await (await chooser).element().getAttribute('accept')) ?? '').split(',').map((part) => part.trim())
  for (const suffix of ['.turbollm-chat.json', '.turbollm-chat.zip']) expect(accepted).toContain(suffix)
  await page.goto('/workspace/chat')
  await page.getByTestId('mggl.sidebar.more').click()
  await page.getByTestId('mggl.sidebar.more.menu').getByTestId('chat.sidebar.new_folder').click()
  await expect(page.getByPlaceholder('Folder name…'), 'MGGL-W-005.4 the moved New folder shows the folder name field').toBeVisible()
})

test('MGGL-W-005.5 More actions is labelled, opens by keyboard, keeps focus inside its menu until closed, and passes an accessibility scan', async ({ page }) => {
  await openAt(page, LAYOUTS[0], '/workspace/media')
  const more = page.getByTestId('mggl.sidebar.more')
  await more.focus()
  const snapshot = await more.ariaSnapshot()
  expect(snapshot).toContain(galleryText('mggl.sidebar.more'))
  await expect(more).toHaveAttribute('aria-haspopup', 'menu')
  await page.keyboard.press('Enter')
  const menu = page.getByTestId('mggl.sidebar.more.menu')
  await expect(menu).toBeVisible()
  const focusInMenu = () => menu.evaluate((element) => element.contains(document.activeElement))
  expect(await focusInMenu()).toBe(true)
  expect(await accessibilityViolations(page, '[data-testid="mggl.sidebar.more.menu"]')).toEqual([])
  for (let press = 0; press < 4; press++) await page.keyboard.press('Tab')
  await expect(menu).toBeVisible()
  expect(await focusInMenu(), 'Tab keeps focus in the open menu').toBe(true)
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(more).toBeFocused()
  await page.keyboard.press('Space')
  await expect(menu).toBeVisible()
  await page.keyboard.press('ArrowDown')
  expect(await focusInMenu()).toBe(true)
})

/** The search field's minimum width as the build draws it: its placeholder's laid-out width plus the field's
 *  horizontal padding and border (plan section 2.4: the field's measured minimum). */
function searchMinimum(page: Page): Promise<number> {
  return page.getByTestId('chat.sidebar.search').evaluate((field) => {
    if (!(field instanceof HTMLInputElement)) throw new Error('the search field is not an input')
    const style = getComputedStyle(field)
    const probe = document.createElement('span')
    probe.textContent = field.placeholder
    probe.style.font = style.font
    probe.style.position = 'absolute'
    probe.style.visibility = 'hidden'
    probe.style.whiteSpace = 'pre'
    document.body.appendChild(probe)
    const text = probe.getBoundingClientRect().width
    probe.remove()
    const sides = ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'] as const
    return text + sides.reduce((sum, side) => sum + Number.parseFloat(style[side]), 0)
  })
}
