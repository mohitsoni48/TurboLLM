// flow:mgch-markdown-image-sources (MGCH-C-095.1 to MGCH-C-095.5): model-script answers "show me" with a markdown image
// of a given source; the turn is sent through the composer. Only an http or https source may load (owner decision
// SF-5: chat replies only); any other source shows its alt text and loads nothing, in the live reply and after a
// reload. Net-capture records every request the page makes, sent or failed. Chrome resolves only loopback and
// `example.com` (mapped to the local https fixture serving a 4 by 4 PNG); DNS lookups themselves are not visible to
// Playwright, so "no lookup for media-items.abc" is observed as no request to any URL naming it.
import { expect, type Page, test } from '@playwright/test'
import { messages, newChat, scriptNextReply } from './mgch-daemon-api'
import { type CapturedRequest, captureRequests, countLoaders, openChat, shownText } from './mgch-page'
import { MGCH_MAPPED_HOST } from './mgch-ports'

const SHOWN_DEADLINE_MS = 30_000
const CAT_URL = `https://${MGCH_MAPPED_HOST}/cat.png`

interface Turn {
  page: Page
  requests: CapturedRequest[]
  text: string
  loaders: number
}

/** Opens a new chat, sends "show me" through the composer with model-script answering `reply`, and reads the last
 *  reply's text and loaders once the turn is stored and shown. */
async function sendShowMe(page: Page, reply: string, criterion: string): Promise<Turn> {
  const chat = await newChat(criterion)
  await openChat(page, chat)
  const requests = captureRequests(page)
  await scriptNextReply({ text: reply })
  await page.getByTestId('chat.composer.input').fill('show me')
  await page.getByTestId('chat.composer.send').click()
  await expect.poll(async () => (await messages(chat)).at(-1)?.content, { message: `${criterion} the reply is stored`, timeout: SHOWN_DEADLINE_MS }).toBe(reply)
  const last = page.getByTestId('chat.message.assistant').last()
  await expect(last.getByTestId('chat.reply.text')).toBeVisible({ timeout: SHOWN_DEADLINE_MS })
  await imagesSettled(page)
  return { page, requests, text: await shownText(last.getByTestId('chat.reply.text')), loaders: await countLoaders(last) }
}

async function imagesSettled(page: Page): Promise<void> {
  await page.waitForFunction(() => Array.from(document.images).every((image) => image.complete), undefined, { timeout: SHOWN_DEADLINE_MS })
}

/** Reloads the chat and answers the requests the page made from the reload on. */
async function requestsAfterReload(page: Page): Promise<CapturedRequest[]> {
  const requests = captureRequests(page)
  await page.reload()
  await expect(page.getByTestId('chat.message.assistant').last().getByTestId('chat.reply.text')).toBeVisible({ timeout: SHOWN_DEADLINE_MS })
  await imagesSettled(page)
  return requests
}

function naming(requests: CapturedRequest[], matches: (url: string) => boolean): string[] {
  return requests.filter((request) => matches(request.url)).map((request) => `${request.url}${request.failed ? ` (failed: ${request.failed})` : ''}`)
}

const namesMediaItems = (url: string) => url.includes('media-items.abc')

test('MGCH-C-095.1 flow:mgch-markdown-image-sources ![Cat on Beach](media-items.abc) reads "Cat on Beach" as plain text, loads nothing and requests no URL naming media-items.abc, also after a reload', async ({ page }) => {
  const criterion = 'MGCH-C-095.1'
  const turn = await sendShowMe(page, '![Cat on Beach](media-items.abc)', criterion)
  expect(turn.text, `${criterion} the alt text reads as plain text`).toContain('Cat on Beach')
  expect(turn.loaders, `${criterion} no element in the reply loads a URL`).toBe(0)
  expect(naming(turn.requests, namesMediaItems), `${criterion} no request names media-items.abc`).toEqual([])
  expect(naming(await requestsAfterReload(page), namesMediaItems), `${criterion} none after the reload`).toEqual([])
})

test('MGCH-C-095.2 flow:mgch-markdown-image-sources ![cat](images/cat.png) loads nothing and no request ends in images/cat.png, also after a reload', async ({ page }) => {
  const criterion = 'MGCH-C-095.2'
  const relative = (url: string) => new URL(url).pathname.endsWith('images/cat.png')
  const turn = await sendShowMe(page, '![cat](images/cat.png)', criterion)
  expect(turn.loaders, `${criterion} no element in the reply loads a URL`).toBe(0)
  expect(naming(turn.requests, relative), `${criterion} no request ends in images/cat.png`).toEqual([])
  expect(naming(await requestsAfterReload(page), relative), `${criterion} none after the reload`).toEqual([])
})

test('MGCH-C-095.3 flow:mgch-markdown-image-sources ![cat](data:image/png;base64,…) reads "cat" and loads nothing, also after a reload', async ({ page }) => {
  const criterion = 'MGCH-C-095.3'
  const dataUri = (url: string) => url.startsWith('data:')
  const turn = await sendShowMe(page, '![cat](data:image/png;base64,iVBORw0KGgo=)', criterion)
  expect(turn.text, `${criterion} the alt text reads as plain text`).toBe('cat')
  expect(turn.loaders, `${criterion} no element in the reply loads a URL`).toBe(0)
  expect(naming(turn.requests, dataUri), `${criterion} no data URI is loaded`).toEqual([])
  expect(naming(await requestsAfterReload(page), dataUri), `${criterion} none after the reload`).toEqual([])
})

test('MGCH-C-095.4 flow:mgch-markdown-image-sources ![cat](https://example.com/cat.png) shows the 4 by 4 PNG as one image with one request to that URL, as today', async ({ page }) => {
  const criterion = 'MGCH-C-095.4'
  const turn = await sendShowMe(page, `![cat](${CAT_URL})`, criterion)
  const images = page.getByTestId('chat.message.assistant').last().locator('img')
  expect(turn.loaders, `${criterion} one element loads a URL`).toBe(1)
  await expect(images).toHaveCount(1)
  expect(await images.evaluate((image: HTMLImageElement) => [image.complete, image.naturalWidth, image.naturalHeight]), `${criterion} it shows the 4 by 4 PNG`).toEqual([true, 4, 4])
  expect(naming(turn.requests, (url) => url === CAT_URL), `${criterion} one request to ${CAT_URL}`).toEqual([CAT_URL])
})

test('MGCH-C-095.5 flow:mgch-markdown-image-sources "before ![](media-items.abc) after" reads "before after" with nothing between and loads nothing, also after a reload', async ({ page }) => {
  const criterion = 'MGCH-C-095.5'
  const turn = await sendShowMe(page, 'before ![](media-items.abc) after', criterion)
  expect(turn.text, `${criterion} nothing between the words beyond the spacing`).toBe('before after')
  expect(turn.loaders, `${criterion} no element in the reply loads a URL`).toBe(0)
  expect(naming(turn.requests, namesMediaItems), `${criterion} no request names media-items.abc`).toEqual([])
  expect(naming(await requestsAfterReload(page), namesMediaItems), `${criterion} none after the reload`).toEqual([])
})
