// The viewer's media area hugs the item (checks.md flow:mggl-viewer-fit, MGGL-C-067.1 to .3; MGGL-C-111;
// golden:mggl-contained-picture), and every details label is drawn beside its value and the viewer passes an
// accessibility scan (flow:mggl-viewer-labelled-rows' layout observation, a11y:mggl-viewer-rows, MGGL-C-066.1,
// MGGL-C-066.5; the rows themselves run in src/media/gallery/gallery-viewer-rows.test.tsx). Chrome over a real daemon.
import { expect, type Page, test } from '@playwright/test'
import { fitJudge } from '../../../src/test/mggl-layout-judges'
import { accessibilityViolations, BAND_ITEMS, bandBounds, boxOf, CELLS, cell, drawnPicture, openIn, seed, seedBands } from './mggl-layout'

let ids: Record<string, string> = {}

test.beforeAll(async () => {
  ids = await seedBands('Viewer fit')
})

/** Opens the viewer of `mediaId` and waits until its picture is decoded, or its video's first frame shows paused. */
async function openViewer(page: Page, mediaId: string): Promise<void> {
  await page.goto(`/workspace/media/${mediaId}`)
  const media = page.getByTestId('mggl.viewer.media')
  await expect(media).toBeVisible({ timeout: 30_000 })
  await page.waitForFunction(() => {
    const area = document.querySelector('[data-testid="mggl.viewer.media"]')
    const shown = area?.matches('img, video') ? area : area?.querySelector('img, video')
    if (shown instanceof HTMLImageElement) return shown.complete && shown.naturalWidth > 0
    return shown instanceof HTMLVideoElement && shown.readyState >= 2
  })
}

test('MGGL-C-067.1 MGGL-C-067.2 MGGL-C-111 at 1440 x 900 each band item\'s media area leaves no bar wider than value:mggl.viewer.max_bar_px', async ({ page }) => {
  for (const name of ['1440-light', '1440-dark']) {
    await openIn(page, cell(name), '/workspace/media')
    for (const item of BAND_ITEMS) {
      await openViewer(page, ids[item.name])
      const area = page.getByTestId('mggl.viewer.media')
      const bounds = bandBounds(item.name)
      const drawn = await drawnPicture(area, bounds)
      expect(drawn.bandsOnEdges, `${name} ${item.name} drawn whole`).toBe(true)
      const verdict = fitJudge('viewer', await boxOf(area), drawn.box, bounds.item)
      expect(verdict, `${name} ${item.name} (${item.name === 'band-1024x1024' ? 'MGGL-C-067.1' : 'MGGL-C-067.2'})`).toMatchObject({ whole: true, undistorted: true, passes: true })
    }
  }
})

test('MGGL-C-067.3 at every window width the viewer shows every band item whole and undistorted', async ({ page }) => {
  for (const layout of CELLS) {
    await openIn(page, layout, '/workspace/media')
    for (const item of BAND_ITEMS) {
      await openViewer(page, ids[item.name])
      const area = page.getByTestId('mggl.viewer.media')
      const bounds = bandBounds(item.name)
      const drawn = await drawnPicture(area, bounds)
      expect(drawn.bandsOnEdges, `${layout.name} ${item.name} not cropped`).toBe(true)
      const verdict = fitJudge('viewer', await boxOf(area), drawn.box, bounds.item)
      expect({ whole: verdict.whole, undistorted: verdict.undistorted }, `${layout.name} ${item.name}`).toEqual({ whole: true, undistorted: true })
    }
  }
})

test('MGGL-C-066.1 MGGL-C-066.5 every details label is drawn inside the viewer beside its value, and the viewer passes an accessibility scan', async ({ page }) => {
  const { ids: [chatItem] } = await seed({ chat: 'Trip ideas', items: [{ name: 'band-1024x1024.png', type: 'image' }] })
  const { ids: [apiItem] } = await seed({ items: [{ name: 'band-1024x1024.png', type: 'image' }] })
  await openIn(page, cell('1440-light'), '/workspace/media')
  for (const id of [chatItem, apiItem]) {
    await openViewer(page, id)
    const viewer = await boxOf(page.getByTestId('mggl.viewer'))
    const rows = page.getByTestId('mggl.viewer.details').getByTestId('mggl.viewer.row')
    const count = await rows.count()
    expect(count).toBeGreaterThan(0)
    for (let index = 0; index < count; index++) {
      const label = await boxOf(rows.nth(index).getByTestId('mggl.viewer.label'))
      expect(label.width > 0 && label.height > 0, `row ${index} label drawn`).toBe(true)
      expect(label.x >= viewer.x && label.x + label.width <= viewer.x + viewer.width, `row ${index} label inside the viewer`).toBe(true)
    }
    expect(await accessibilityViolations(page, '[data-testid="mggl.viewer"]')).toEqual([])
  }
})
