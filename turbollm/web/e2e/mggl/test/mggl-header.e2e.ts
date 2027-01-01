// The item count is shown once, and the filtered count sits beside the filters (checks.md flow:mggl-header-count-once,
// MGGL-C-063.1 and .2 in the 1440-light cell and the 390-dark control cell; MGGL-C-111). The rest of the method runs in
// src/media/gallery/gallery-header-counts.test.tsx. Chrome over a real daemon, which other checks also seed, so the
// counts are read from the storage figure rather than assumed.
import { expect, test } from '@playwright/test'
import { boxOf, cell, openIn, seed } from './mggl-layout'

test.beforeAll(async () => {
  await seed({ chat: 'Header counts', items: [{ name: 'band-1024x1024.png', type: 'image' }, { name: 'band-1280x720.mp4', type: 'video' }] })
})

for (const name of ['1440-light', '390-dark']) {
  test(`MGGL-C-063.1 MGGL-C-063.2 MGGL-C-111 (${name}) unfiltered the count is only in the storage figure; filtered, the result count sits on the filter row`, async ({ page }) => {
    await openIn(page, cell(name), '/workspace/media')
    await expect(page.getByTestId('mggl.storage')).toHaveText(/\d/, { timeout: 30_000 })
    await expect(page.getByTestId('mggl.result_count'), 'MGGL-C-063.1 no result count unfiltered').toBeHidden()
    await page.getByTestId('mggl.filter.type.images').click()
    const count = page.getByTestId('mggl.result_count')
    await expect(count).toBeVisible()
    await expect(count).toHaveText(/\d/)
    const countBox = await boxOf(count)
    const typeBox = await boxOf(page.getByTestId('mggl.filter.type'))
    const centre = countBox.y + countBox.height / 2
    expect(centre >= typeBox.y && centre <= typeBox.y + typeBox.height, 'MGGL-C-063.2 beside the filters, on their row').toBe(true)
    await page.getByTestId('mggl.filter.type.all').click()
    await expect(count, 'MGGL-C-063.3 cleared').toBeHidden()
  })
}
