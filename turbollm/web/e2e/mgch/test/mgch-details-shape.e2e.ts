// contract:mgch-details-shape (MGCH-C-038.3, MGCH-C-038.4): the real daemon's Details route and the real web client run
// against each other with nothing between them (no route stub, no request interception, no hand-written answer). The
// daemon's answer is read straight from its origin and compared with the parent's job status read and media read
// (owner decision SF-1: the media records equal `GET /api/v1/media/:id`; SB-8: no credential or request key); the
// page's own Details responses (Playwright response events) must be byte-equal to it, and the panel shows them.
//
// The method's precondition names a workflow that ignores the negative prompt; test-backend's workflow reads it, so
// `ignored_fields` is compared with the record as it is, not required to name `negative_prompt` (MGCH-C-038.2 covers
// that in the daemon tests).
import { expect, type Locator, type Page, type Response, test } from '@playwright/test'
import { type DoneGeneration, generate, jobRecord, mediaRead, newChat, partDetails } from './mgch-daemon-api'
import { browserNumber, collectConsoleErrors, openChat, shownText } from './mgch-page'
import { chatText } from './mgch-spec-tables'

const SHOWN_DEADLINE_MS = 30_000
const JOB_FIELDS = ['id', 'mode', 'requested', 'resolved', 'workflow', 'ignored_fields'] as const

/** The daemon's own Details answer, checked against the parent's job and media reads; answers its exact body text. */
async function daemonAnswerMatchesParent(chatId: string, generation: DoneGeneration, criterion: string): Promise<string> {
  const record = await jobRecord(generation.jobId)
  const media = await Promise.all(generation.mediaIds.map((id) => mediaRead(id)))
  const answer = await partDetails(chatId, generation)
  expect(answer.status, `${criterion} the Details read answers 200: ${answer.text}`).toBe(200)
  const body = answer.json as Record<string, unknown>
  expect(Object.keys(body).sort(), `${criterion} the answer is {job, media}, nothing flattened beside them (no top-level prompt, seed or size): ${answer.text}`).toEqual(['job', 'media'])
  const job = body.job as Record<string, unknown>
  for (const field of JOB_FIELDS) expect(job[field], `${criterion} job.${field} equals the parent's status read`).toEqual(record[field])
  expect(Object.keys(job).filter((key) => key === 'credential' || key === 'request_key'), `${criterion} SB-8: the job record holds no credential or request key`).toEqual([])
  expect(body.media, `${criterion} SF-1: media equals the parent's media read of the part's items`).toEqual(media)
  return answer.text
}

/** Every Details response the page receives, by request path. */
function captureDetailsResponses(page: Page): Map<string, Response[]> {
  const byPath = new Map<string, Response[]>()
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname
    if (!path.endsWith('/details')) return
    byPath.set(path, [...(byPath.get(path) ?? []), response])
  })
  return byPath
}

async function pageReceivedDaemonAnswer(byPath: Map<string, Response[]>, chatId: string, generation: DoneGeneration, daemonText: string, criterion: string): Promise<void> {
  const path = `/api/v1/conversations/${chatId}/messages/${generation.messageId}/parts/${generation.partId}/details`
  const responses = byPath.get(path) ?? []
  expect(responses.length, `${criterion} exactly one Details request for this card`).toBe(1)
  expect(responses[0].status(), `${criterion} answered 200`).toBe(200)
  expect((await responses[0].body()).toString('utf8'), `${criterion} the body the browser received is byte-equal to the daemon's answer`).toBe(daemonText)
}

/** Opens the chat, opens Details of its only card and answers the panel's text; console errors are collected from
 *  the moment the card is shown. */
async function openDetails(page: Page, chatId: string, criterion: string): Promise<{ card: Locator; shown: string; consoleErrors: string[] }> {
  await openChat(page, chatId)
  const card = page.getByTestId('mgch.card')
  await expect(card).toHaveCount(1, { timeout: SHOWN_DEADLINE_MS })
  const consoleErrors = collectConsoleErrors(page)
  await card.getByTestId('mgch.result.details').click()
  const panel = card.getByTestId('mgch.result.details_panel')
  await expect(panel, `${criterion} the card shows its details panel`).toBeVisible({ timeout: SHOWN_DEADLINE_MS })
  return { card, shown: await shownText(panel), consoleErrors }
}

test('MGCH-C-038.3 contract:mgch-details-shape an image part’s Details answers {job, media} equal to the parent reads, the browser receives exactly that answer, and the panel shows mode, prompt, size, steps and seed with no error', async ({ page }) => {
  const criterion = 'MGCH-C-038.3'
  const chat = await newChat(criterion)
  const image = await generate(chat, 'image', 'a red fox', { negative_prompt: 'blurry', steps: 20, size: '1216x832' })
  const record = await jobRecord(image.jobId)
  expect((record.requested as Record<string, unknown>).seed ?? null, `${criterion} precondition: an empty seed was sent`).toBeNull()
  const daemonText = await daemonAnswerMatchesParent(chat, image, criterion)

  const responses = captureDetailsResponses(page)
  const { card, shown, consoleErrors } = await openDetails(page, chat, criterion)

  const resolved = record.resolved as Record<string, number>
  const size = `${await browserNumber(page, 1216)} × ${await browserNumber(page, 832)}`
  expect([resolved.width, resolved.height], `${criterion} precondition: the job resolved 1216 by 832`).toEqual([1216, 832])
  expect(shown, `${criterion} mode`).toContain(chatText('mgch.panel.mode_image'))
  expect(shown, `${criterion} prompt`).toContain('a red fox')
  expect(shown, `${criterion} resolved size in the browser's number format`).toContain(size)
  expect(shown, `${criterion} steps`).toContain(`${chatText('mgch.panel.steps')} ${await browserNumber(page, 20)}`)
  expect(shown, `${criterion} the seed the job resolved`).toContain(`${chatText('mgch.panel.seed')} ${await browserNumber(page, resolved.seed)}`)
  await expect(card.getByTestId('mgch.result.details_error'), `${criterion} no Details error in the card`).toHaveCount(0)
  await pageReceivedDaemonAnswer(responses, chat, image, daemonText, criterion)
  expect(consoleErrors, `${criterion} no console error`).toEqual([])
})

test('MGCH-C-038.4 contract:mgch-details-shape a video part’s Details answers {job, media} equal to the parent reads, and the panel shows the length from the job record and the media item’s duration', async ({ page }) => {
  const criterion = 'MGCH-C-038.4'
  const chat = await newChat(criterion)
  const video = await generate(chat, 'video', 'waves', { length_s: 2 })
  const record = await jobRecord(video.jobId)
  const [media] = await Promise.all(video.mediaIds.map((id) => mediaRead(id)))
  const daemonText = await daemonAnswerMatchesParent(chat, video, criterion)

  const responses = captureDetailsResponses(page)
  const { card, shown, consoleErrors } = await openDetails(page, chat, criterion)

  const lengthS = (record.resolved as Record<string, number>).length_s
  expect(lengthS, `${criterion} precondition: the record resolved length 2`).toBe(2)
  const lengthRow = `${chatText('mgch.panel.length')} ${await browserNumber(page, lengthS)}`
  expect(shown, `${criterion} mode`).toContain(chatText('mgch.panel.mode_video'))
  expect(shown, `${criterion} the length from the job record`).toContain(lengthRow)
  const durationS = Number(media.duration_s)
  const durationForms = await Promise.all([0, 1, 2].map((digits) => browserNumber(page, durationS, digits)))
  const besideLength = shown.replace(lengthRow, '')
  expect(durationForms.some((form) => besideLength.includes(form)), `${criterion} the media item's duration ${durationS} s is shown beside the length: "${shown}"`).toBe(true)
  await expect(card.getByTestId('mgch.result.details_error'), `${criterion} no Details error in the card`).toHaveCount(0)
  await pageReceivedDaemonAnswer(responses, chat, video, daemonText, criterion)
  expect(consoleErrors, `${criterion} no console error`).toEqual([])
})
