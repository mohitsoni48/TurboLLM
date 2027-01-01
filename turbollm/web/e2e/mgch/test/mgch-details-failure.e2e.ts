// flow:mgch-details-failure (MGCH-C-094.1, MGCH-C-094.2, MGCH-C-094.3): chat E holds two done image results and one
// text reply. The Details route control (mgch-stack.ts, in the dev server in front of its proxy to the daemon) bends
// only the next Details read with the answer of an approved vector case: 500 (da-004), a flat summary (da-003) or no
// answer at all (da-006, which the client must end at its own deadline). The real client still makes and reads every
// request. A page marker shows a reload or a blank page; the composer must still take text.
import { expect, type Page, test } from '@playwright/test'
import type { DetailsRouteAnswer } from './mgch-details-control'
import { armDetailsRoute, generate, newChat, textTurn } from './mgch-daemon-api'
import { captureRequests, openChat, readPageMarker, setPageMarker } from './mgch-page'
import { chatText, clientReadDeadlineMs } from './mgch-spec-tables'

const SHOWN_DEADLINE_MS = 30_000
/** Time past the client's own deadline for the held read to be shown as failed. */
const DEADLINE_MARGIN_MS = 5_000

/** Chat E: two done image results, then a user message "hello" and the text reply "Hi there.". */
async function chatE(criterion: string): Promise<string> {
  const chat = await newChat(criterion)
  await generate(chat, 'image', 'a red fox')
  await generate(chat, 'image', 'a grey wolf')
  await textTurn(chat, 'hello', 'Hi there.')
  return chat
}

async function openChatE(page: Page, chat: string): Promise<string> {
  await openChat(page, chat)
  await expect(page.getByTestId('mgch.card')).toHaveCount(2, { timeout: SHOWN_DEADLINE_MS })
  await expect(page.getByTestId('chat.reply.text').last()).toBeVisible({ timeout: SHOWN_DEADLINE_MS })
  return setPageMarker(page)
}

/** Arms `answer`, activates Details of card 0 and checks the failure stays inside that card and the page lives on. */
async function failingReadStaysInCard(page: Page, answer: DetailsRouteAnswer, marker: string, criterion: string, deadlineMs: number): Promise<void> {
  const cards = page.getByTestId('mgch.card')
  await armDetailsRoute(answer)
  await cards.nth(0).getByTestId('mgch.result.details').click()
  await expect(cards.nth(0).getByTestId('mgch.result.details_error'), `${criterion} ${answer}: card 0 shows the Details error`).toHaveText(chatText('mgch.result.details_failed'), { timeout: deadlineMs })
  await expect(cards.nth(1).getByTestId('mgch.result.details_error'), `${criterion} ${answer}: card 1 shows none`).toHaveCount(0)
  await expect(page.getByTestId('chat.message.user').first(), `${criterion} ${answer}: the user messages stay shown`).toBeVisible()
  await expect(page.getByTestId('chat.reply.text').last(), `${criterion} ${answer}: the text reply stays shown`).toBeVisible()
  const composer = page.getByTestId('chat.composer.input')
  await composer.click()
  await composer.fill('still here')
  await expect(composer, `${criterion} ${answer}: the composer takes text`).toHaveValue('still here')
  await composer.fill('')
  expect(await readPageMarker(page), `${criterion} ${answer}: the page neither reloaded nor went blank`).toBe(marker)
}

test('MGCH-C-094.1 flow:mgch-details-failure a Details read answering 500 shows the Details error in that card only, and the chat and composer stay shown and usable', async ({ page }) => {
  const chat = await chatE('MGCH-C-094.1')
  const marker = await openChatE(page, chat)
  await failingReadStaysInCard(page, 'error_500', marker, 'MGCH-C-094.1', SHOWN_DEADLINE_MS)
})

test('MGCH-C-094.1 flow:mgch-details-failure a Details read that never answers fails at the client’s own deadline with the Details error in that card only (da-006)', async ({ page }) => {
  test.setTimeout(clientReadDeadlineMs() + 120_000)
  const chat = await chatE('MGCH-C-094.1 held')
  const marker = await openChatE(page, chat)
  await failingReadStaysInCard(page, 'no_answer', marker, 'MGCH-C-094.1', clientReadDeadlineMs() + DEADLINE_MARGIN_MS)
})

test('MGCH-C-094.2 flow:mgch-details-failure a Details read answering a flat object of mode, prompt, seed and steps shows the Details error in that card only and the page does not go blank', async ({ page }) => {
  const chat = await chatE('MGCH-C-094.2')
  const marker = await openChatE(page, chat)
  await failingReadStaysInCard(page, 'flat_summary', marker, 'MGCH-C-094.2', SHOWN_DEADLINE_MS)
})

test('MGCH-C-094.3 flow:mgch-details-failure after each failed read, activating Details again makes one more Details request and shows the details panel in place of the error', async ({ page }) => {
  test.setTimeout(clientReadDeadlineMs() + 180_000)
  const criterion = 'MGCH-C-094.3'
  const chat = await chatE(criterion)
  const requests = captureRequests(page)
  const detailsReads = () => requests.filter((request) => new URL(request.url).pathname.endsWith('/details')).length
  const card = page.getByTestId('mgch.card').nth(0)
  for (const answer of ['error_500', 'flat_summary', 'no_answer'] as const) {
    // A fresh page per answer, so no read cached from the previous round stands in for the failing one.
    const marker = await openChatE(page, chat)
    await failingReadStaysInCard(page, answer, marker, criterion, clientReadDeadlineMs() + DEADLINE_MARGIN_MS)
    const readsBefore = detailsReads()
    await card.getByTestId('mgch.result.details').click()
    await card.getByTestId('mgch.result.details').click()
    await expect(card.getByTestId('mgch.result.details_panel'), `${criterion} ${answer}: the panel shows the job's details`).toBeVisible({ timeout: SHOWN_DEADLINE_MS })
    await expect(card.getByTestId('mgch.result.details_error'), `${criterion} ${answer}: in place of the error`).toHaveCount(0)
    expect(detailsReads() - readsBefore, `${criterion} ${answer}: exactly one more Details request`).toBe(1)
  }
})
