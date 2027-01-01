// Characterisation suite of media-store-integrity (MSTI-C-001.1, MSTI-C-107), browser half, chat: today's done
// results in the chat (MGCH-C-037.1 to .4) and where their bytes come from (flow:msti-chat-video-source,
// flow:msti-chat-image-bytes; MSTI-C-005.1 to .3), in Chrome against the web UI. The page is selected only by the test
// IDs this feature's test-ids.json takes from media-generation/chat (`mgch.result.image`, `mgch.result.video`), and by
// visible text from the Strings tables. Blur is off (the daemon's default), so every item gets its source.
//
// base: 4b04a399 (see src/media/test/characterisation/msti-char-suite.ts for pinned)
import { expect, type Page, type Request, test } from '@playwright/test'
import { MGCH_STRINGS } from '../../../src/media/chat/mgch-strings'
import { MGEN_STRINGS } from '../../../src/media/mgen-strings'
import { deleteMedia, generate, newChat, parentFixtureSha256, sha256, storedFile } from './msti-daemon-api'

const TRANSFER_PATH = '/api/v1/media-transfer/'
const SHOWN_DEADLINE_MS = 30_000

function fill(template: string, prompt: string): string {
  return template.replace('{prompt}', prompt)
}

async function openChat(page: Page, chatId: string): Promise<void> {
  await page.goto(`/workspace/chat/${chatId}`)
}

/** The bytes behind an element's source, read in the page. */
async function sourceBytes(page: Page, mediaId: string): Promise<Buffer> {
  const bytes = await page.locator(`[data-testid="mgch.result.image"][data-media-id="${mediaId}"]`).evaluate(async (image: HTMLImageElement) => {
    const res = await fetch(image.src)
    return Array.from(new Uint8Array(await res.arrayBuffer()))
  })
  return Buffer.from(bytes)
}

test('MGCH-C-037.1 MSTI-C-005.3 characterisation flow:msti-chat-image-bytes a done image shows inline at its aspect ratio with its alt text, and the bytes behind it are the stored file’s', async ({ page }) => {
  const prompt = 'a red fox'
  const chat = await newChat('MGCH-C-037.1')
  const [item] = await generate(chat, 'image', prompt)
  await openChat(page, chat)
  const image = page.locator(`[data-testid="mgch.result.image"][data-media-id="${item}"]`)
  await expect(image).toBeVisible({ timeout: SHOWN_DEADLINE_MS })
  await expect(image).toHaveAttribute('alt', fill(MGCH_STRINGS['mgch.result.image_alt'], prompt))
  await page.waitForFunction((id) => {
    const shown = document.querySelector(`[data-testid="mgch.result.image"][data-media-id="${id}"]`) as HTMLImageElement | null
    return !!shown && shown.complete && shown.naturalWidth > 0
  }, item)
  const sizes = await image.evaluate((shown: HTMLImageElement) => ({ natural: shown.naturalWidth / shown.naturalHeight, box: shown.getBoundingClientRect().width / shown.getBoundingClientRect().height }))
  expect(Math.abs(sizes.box - sizes.natural), `MGCH-C-037.1 shown at its own aspect ratio: ${JSON.stringify(sizes)}`).toBeLessThan(0.02)
  const shown = sha256(await sourceBytes(page, item))
  expect(shown, 'MSTI-C-005.3 the bytes behind the source are the stored file’s').toBe(storedFile(item).sha256)
  expect(shown, 'MSTI-C-005.3 and the fixture’s').toBe(parentFixtureSha256('output-with-metadata.png'))
})

test('MGCH-C-037.2 MSTI-C-005.1 MSTI-C-005.2 characterisation flow:msti-chat-video-source a done video shows with play controls and paused, its source is a gallery view address, and a seek asks for a later range answered 206', async ({ page }) => {
  const prompt = 'a lighthouse at dusk seek'
  const chat = await newChat('MSTI-C-005.1')
  const [item] = await generate(chat, 'video', prompt)
  const addressPurposes: string[] = []
  const fileReads: string[] = []
  const ranged: { request: Request; start: number }[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.pathname === `/api/v1/media/${item}/address`) addressPurposes.push(String((request.postDataJSON() as { purpose?: string }).purpose))
    if (url.pathname === `/api/v1/media/${item}/file`) fileReads.push(request.url())
    const range = request.headers().range
    if (url.pathname.startsWith(TRANSFER_PATH) && range) ranged.push({ request, start: Number(/bytes=(\d+)-/.exec(range)?.[1] ?? -1) })
  })
  await openChat(page, chat)
  const video = page.getByTestId('mgch.result.video')
  await expect(video).toBeVisible({ timeout: SHOWN_DEADLINE_MS })
  await expect(video).toHaveAttribute('controls', '')
  await expect(video).toHaveAttribute('aria-label', fill(MGCH_STRINGS['mgch.result.video_label'], prompt))
  await page.waitForFunction(() => {
    const shown = document.querySelector('[data-testid="mgch.result.video"]') as HTMLVideoElement | null
    return !!shown && shown.readyState >= 1 && Number.isFinite(shown.duration)
  })
  const source = String(await video.getAttribute('src'))
  expect(new URL(source, page.url()).pathname.startsWith(TRANSFER_PATH), `MSTI-C-005.1 the source is a transfer address: ${source}`).toBe(true)
  expect(addressPurposes, 'MSTI-C-005.1 issued by an address request with purpose view').toContain('view')
  expect(await video.evaluate((shown: HTMLVideoElement) => shown.paused), 'MGCH-C-037.2 it does not start by itself').toBe(true)

  const heapBefore = await page.evaluate(() => (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0)
  const startsBeforeSeek = ranged.map((entry) => entry.start)
  await video.evaluate((shown: HTMLVideoElement) => {
    shown.currentTime = shown.duration / 2
  })
  await page.waitForFunction(() => {
    const shown = document.querySelector('[data-testid="mgch.result.video"]') as HTMLVideoElement | null
    return !!shown && !shown.seeking && shown.readyState >= 3
  }, undefined, { timeout: 30_000 })
  const later = ranged.filter((entry) => entry.start > Math.max(0, ...startsBeforeSeek))
  expect(later.length, `MSTI-C-005.2 a range past the bytes already asked for: ${JSON.stringify(ranged.map((entry) => entry.start))}`).toBeGreaterThan(0)
  const answered = await Promise.all(later.map(async (entry) => (await entry.request.response())?.status()))
  expect(answered, 'MSTI-C-005.2 answered 206').toContain(206)
  expect(fileReads, 'MSTI-C-005.1 no read of the parent media file').toEqual([])
  const heapAfter = await page.evaluate(() => (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0)
  expect(heapAfter - heapBefore, 'the page’s memory grows by less than the file').toBeLessThan(64 * 1024 * 1024)
})

test('MGCH-C-037.3 characterisation a job with two outputs shows both items in the reply', async ({ page }) => {
  const chat = await newChat('MGCH-C-037.3')
  const items = await generate(chat, 'image', 'two foxes')
  expect(items.length, 'the job stored two items').toBe(2)
  await openChat(page, chat)
  for (const item of items) await expect(page.locator(`[data-testid="mgch.result.image"][data-media-id="${item}"]`)).toBeVisible({ timeout: SHOWN_DEADLINE_MS })
})

test('MGCH-C-037.4 characterisation a deleted item’s place shows the deleted text', async ({ page }) => {
  const chat = await newChat('MGCH-C-037.4')
  const [item] = await generate(chat, 'image', 'a fox to delete')
  await deleteMedia(item)
  await openChat(page, chat)
  await expect(page.getByText(MGEN_STRINGS['mgen.media.deleted'], { exact: true })).toBeVisible({ timeout: SHOWN_DEADLINE_MS })
  await expect(page.locator(`[data-testid="mgch.result.image"][data-media-id="${item}"]`)).toHaveCount(0)
})
