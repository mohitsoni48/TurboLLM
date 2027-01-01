// A tile shows the whole item and its menu button stays readable off the picture (checks.md flow:mggl-tile-shape,
// MGGL-C-065.1 to .3, and flow:mggl-tile-menu-contrast, MGGL-C-065.4; golden:mggl-contained-picture; MGGL-C-111), in
// Chrome over a real daemon, in every cell the methods list. Owner decision SF-4: the picture area is square.
import { expect, test } from '@playwright/test'
import { containFit, contrast, fitJudge } from '../../../src/test/mggl-layout-judges'
import { BAND_ITEMS, bandBounds, boxOf, CELLS, cell, drawnPicture, iconColours, openIn, seed, seedBands, styleOf, tileOf } from './mggl-layout'

const ONE_PX = 1

test('MGGL-C-065.1 MGGL-C-065.2 MGGL-C-065.3 MGGL-C-111 every tile has one square picture area holding the whole, undistorted, centred thumbnail, with the menu and marks in a caption below it', async ({ page }) => {
  const ids = await seedBands('Tile shapes')
  for (const layout of CELLS) {
    await openIn(page, layout, '/workspace/media')
    const areas = []
    for (const item of BAND_ITEMS) {
      const tile = tileOf(page, ids[item.name])
      await expect(tile.getByTestId('mggl.tile.thumb')).toBeVisible({ timeout: 30_000 })
      await tile.getByTestId('mggl.tile.thumb').evaluate((image: HTMLImageElement) => image.decode())
      const picture = tile.getByTestId('mggl.tile.picture')
      const area = await boxOf(picture)
      areas.push(area)
      expect(Math.abs(area.width - area.height), `${layout.name} ${item.name} picture area is square (SF-4)`).toBeLessThanOrEqual(ONE_PX)
      const bounds = bandBounds(item.name)
      const drawn = await drawnPicture(picture, bounds)
      expect(drawn.bandsOnEdges, `${layout.name} ${item.name} every band on its own edge (not cropped)`).toBe(true)
      const verdict = fitJudge('tile', area, drawn.box, bounds.item)
      expect(verdict, `${layout.name} ${item.name} judged`).toMatchObject({ whole: true, undistorted: true, passes: true })
      const expected = containFit(area, bounds.item)
      expect(Math.abs(drawn.box.x - area.x - expected.x), `${layout.name} ${item.name} centred across`).toBeLessThanOrEqual(ONE_PX)
      expect(Math.abs(drawn.box.y - area.y - expected.y), `${layout.name} ${item.name} centred down`).toBeLessThanOrEqual(ONE_PX)
      expect(Math.abs(drawn.box.width - expected.width), `${layout.name} ${item.name} scaled to fit`).toBeLessThanOrEqual(ONE_PX)
      const caption = await boxOf(tile.getByTestId('mggl.tile.caption'))
      expect(caption.y, `${layout.name} ${item.name} caption below the picture area`).toBeGreaterThanOrEqual(area.y + area.height - 0.5)
      for (const id of ['mggl.tile.menu', 'mggl.tile.type_mark']) {
        const inner = await boxOf(tile.getByTestId(id))
        expect(inner.x >= caption.x - 0.5 && inner.y >= caption.y - 0.5 && inner.x + inner.width <= caption.x + caption.width + 0.5 && inner.y + inner.height <= caption.y + caption.height + 0.5, `${layout.name} ${item.name} ${id} inside the caption`).toBe(true)
      }
    }
    for (const area of areas) {
      expect(Math.abs(area.width - areas[0].width), `${layout.name} one shape`).toBeLessThanOrEqual(ONE_PX)
      expect(Math.abs(area.height - areas[0].height), `${layout.name} one shape`).toBeLessThanOrEqual(ONE_PX)
    }
  }
})

test('MGGL-C-065.1 MGGL-C-111 boundary: tile boxes do not move while thumbnails decode', async ({ page }) => {
  const ids = await seedBands('Tile steadiness')
  const layout = cell('1440-light')
  await page.route('**/api/v1/media/*/thumbnail', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500))
    await route.continue()
  })
  await openIn(page, layout, '/workspace/media')
  const tile = tileOf(page, ids['band-2048x1024'])
  await expect(tile).toBeVisible({ timeout: 30_000 })
  const before = await boxOf(tile.getByTestId('mggl.tile.picture'))
  await expect(tile.getByTestId('mggl.tile.thumb')).toBeVisible({ timeout: 30_000 })
  const after = await boxOf(tile.getByTestId('mggl.tile.picture'))
  expect(after).toEqual(before)
})

test('MGGL-C-065.4 the menu button icon has at least 3 to 1 contrast over an all-white and an all-black image, in light and dark', async ({ page }) => {
  const { ids } = await seed({ chat: 'Contrast', items: [{ name: 'plain-white-1024.png', type: 'image' }, { name: 'plain-black-1024.png', type: 'image' }] })
  const [white, black] = ids
  for (const name of ['1440-light', '1440-dark', '390-light', '390-dark']) {
    await openIn(page, cell(name), '/workspace/media')
    for (const [what, id] of [['white', white], ['black', black]] as const) {
      const tile = tileOf(page, id)
      await expect(tile.getByTestId('mggl.tile.thumb')).toBeVisible({ timeout: 30_000 })
      const colours = await iconColours(tile.getByTestId('mggl.tile.menu'))
      const verdict = contrast(colours.icon, colours.behind)
      expect(verdict.passes, `${name} over the ${what} image: ${colours.icon} on ${colours.behind} is ${verdict.ratio}`).toBe(true)
      const panel = await styleOf(tile.getByTestId('mggl.tile.caption'))
      expect(sameColour(colours.behind, panel.backgroundColor), `${name} ${what}: the icon sits on the caption strip's panel colour (MGGL-C-111)`).toBe(true)
    }
  }
})

/** A captured `#rrggbb` and a computed `rgb(...)` colour agree within capture rounding. */
function sameColour(hex: string, computed: string): boolean {
  const captured = [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16))
  const channels = (computed.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(Number)
  return channels.length === 3 && captured.every((channel, index) => Math.abs(channel - channels[index]) <= 2)
}
