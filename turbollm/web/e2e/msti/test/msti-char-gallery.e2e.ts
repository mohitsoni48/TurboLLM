// Characterisation suite of media-store-integrity (MSTI-C-001.1, MSTI-C-107), browser half, gallery: today's viewer
// video (MGGL-C-006.2), delete (MGGL-C-008.6, the gallery half of flow:msti-single-delete-leaves-file for
// MSTI-C-003.1) and download (MGGL-C-020.1, .4), in Chrome against the web UI. Gallery screens are selected by the test
// IDs this feature's test-ids.json takes from the gallery's own file (`mggl.tile`, `mggl.viewer.delete`,
// `mggl.delete.confirm`); every other element by its role and its name from the gallery's text.
//
// base: 4b04a399 (see src/media/test/characterisation/msti-char-suite.ts for pinned)
import { readFileSync } from 'node:fs'
import { expect, type Locator, type Page, test } from '@playwright/test'
import { MGGL_STRINGS } from '../../../src/media/gallery/mggl-strings'
import { MGEN_STRINGS } from '../../../src/media/mgen-strings'
import { EventLog } from '../../../../src/media/test/test-support/event-log'
import { daemonOrigin, deleteMedia, generate, newChat, readsDeleted, sha256, storedFile } from './msti-daemon-api'

const SHOWN_DEADLINE_MS = 30_000
const NO_DOWNLOAD_WINDOW_MS = 3_000
const NOTICE_WINDOW_MS = 1_000

async function openViewer(page: Page, mediaId: string): Promise<Locator> {
  await page.goto('/workspace/media')
  const tile = page.locator(`[data-testid="mggl.tile"][data-media-id="${mediaId}"]`)
  await expect(tile).toBeVisible({ timeout: SHOWN_DEADLINE_MS })
  await tile.click()
  const viewer = page.getByRole('dialog')
  await expect(viewer).toBeVisible()
  return viewer
}

test('MGGL-C-006.2 characterisation a video in the viewer stays paused until played and offers play, pause, seek and volume', async ({ page }) => {
  // `video-seek.mp4`: a playable H.264 video (the daemon scripts "seek" prompts with it).
  const [item] = await generate(await newChat('MGGL-C-006.2'), 'video', 'a lighthouse at dusk seek')
  const viewer = await openViewer(page, item)
  const video = viewer.locator('video')
  await expect(video).toBeVisible({ timeout: SHOWN_DEADLINE_MS })
  await page.waitForFunction(() => ((document.querySelector('[role="dialog"] video') as HTMLVideoElement | null)?.readyState ?? 0) >= 1)
  await page.waitForTimeout(NOTICE_WINDOW_MS)
  expect(await video.evaluate((shown: HTMLVideoElement) => shown.paused && shown.currentTime === 0), 'paused at its start until played').toBe(true)
  await expect(viewer.getByRole('button', { name: MGGL_STRINGS['mggl.viewer.play'], exact: true })).toBeVisible()
  await expect(viewer.getByRole('button', { name: MGGL_STRINGS['mggl.viewer.pause'], exact: true })).toBeVisible()
  await expect(viewer.getByRole('slider', { name: MGGL_STRINGS['mggl.viewer.seek'], exact: true })).toBeVisible()
  await expect(viewer.getByRole('slider', { name: MGGL_STRINGS['mggl.viewer.volume'], exact: true })).toBeVisible()
  await viewer.getByRole('button', { name: MGGL_STRINGS['mggl.viewer.play'], exact: true }).click()
  await page.waitForFunction(() => {
    const shown = document.querySelector('[role="dialog"] video') as HTMLVideoElement | null
    return !!shown && (!shown.paused || shown.ended)
  })
})

test('MGGL-C-008.6 MSTI-C-003.1 characterisation confirming a gallery delete twice in quick succession deletes the item once, shows no error, and leaves its file in media storage', async ({ page }) => {
  const [item] = await generate(await newChat('MGGL-C-008.6'), 'image', 'a fox for the gallery delete')
  const events = EventLog.subscribe(daemonOrigin())
  try {
    expect(await events.opened, 'the owner subscriber opened').toBe(200)
    const viewer = await openViewer(page, item)
    await viewer.getByTestId('mggl.viewer.delete').click()
    const confirm = page.getByTestId('mggl.delete.confirm')
    await expect(confirm).toBeVisible()
    await confirm.dblclick({ force: true })
    await events.waitFor((e) => e.event === 'media.deleted' && e.data.id === item, 'its media.deleted')
    await page.waitForTimeout(NOTICE_WINDOW_MS)
    expect(events.named('media.deleted').filter((e) => e.data.id === item).length, 'MGGL-C-008.6 deleted once').toBe(1)
    await expect(page.getByRole('alert').filter({ hasText: /\S/ }), 'MGGL-C-008.6 no error').toHaveCount(0)
    expect(await readsDeleted(item), 'the item reads deleted').toBe(true)
    expect(storedFile(item).present, 'MSTI-C-003.1 its file is still in media storage right after').toBe(true)
  } finally {
    events.close()
  }
})

test('MGGL-C-020.1 characterisation a file downloaded from the viewer has the stored file’s bytes', async ({ page }) => {
  const [item] = await generate(await newChat('MGGL-C-020.1'), 'image', 'a fox to download')
  const viewer = await openViewer(page, item)
  const download = page.waitForEvent('download')
  await viewer.getByRole('button', { name: MGGL_STRINGS['mggl.action.download'], exact: true }).click()
  const saved = await (await download).path()
  expect(sha256(readFileSync(saved)), 'the downloaded bytes are the stored file’s').toBe(storedFile(item).sha256)
})

test('MGGL-C-020.4 characterisation downloading an item deleted after the viewer opened shows the deleted text and saves no file', async ({ page }) => {
  const [item] = await generate(await newChat('MGGL-C-020.4'), 'image', 'a fox deleted before download')
  // The page's notices are blocked, so the viewer still offers download after the delete.
  await page.route('**/api/v1/events**', (route) => route.abort())
  const viewer = await openViewer(page, item)
  await deleteMedia(item)
  let downloads = 0
  page.on('download', () => {
    downloads += 1
  })
  await viewer.getByRole('button', { name: MGGL_STRINGS['mggl.action.download'], exact: true }).click()
  await expect(viewer.getByRole('alert')).toHaveText(MGEN_STRINGS['mgen.media.deleted'], { timeout: SHOWN_DEADLINE_MS })
  await page.waitForTimeout(NO_DOWNLOAD_WINDOW_MS)
  expect(downloads, 'no file was saved').toBe(0)
})
