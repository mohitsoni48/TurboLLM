// measure:mgch-reply-spacing (MGCH-C-093.5): chat H holds a user message "draw" whose reply's first part is a done
// image card, then a user message "hello" whose reply is the text "Hi there." from model-script. In light and dark, at
// 1440 and 390 px, the gap from the bottom of the user message to the reply's visible top is the same for both replies
// within 1 px. The visible top is the top edge of the reply's first painted element (owner decision SF-4: a border,
// background or line of text, including a thinking or tool row), so a margin hidden inside a wrapper counts as gap.
import { type Browser, expect, test } from '@playwright/test'
import { generate, newChat, textTurn } from './mgch-daemon-api'
import { boxOf, openChat, type Theme, visibleTop } from './mgch-page'

const SHOWN_DEADLINE_MS = 30_000
const WINDOWS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const

let chatH: string

test.beforeAll(async () => {
  chatH = await newChat('measure:mgch-reply-spacing')
  await generate(chatH, 'image', 'draw')
  await textTurn(chatH, 'hello', 'Hi there.')
})

/** The gap above the card reply and above the text reply, in one theme and window. */
async function replyGaps(browser: Browser, theme: Theme, window: { width: number; height: number }): Promise<{ card: number; text: number }> {
  const page = await browser.newPage({ viewport: window, deviceScaleFactor: 1 })
  await openChat(page, chatH, theme)
  const replies = page.getByTestId('chat.message.assistant')
  const users = page.getByTestId('chat.message.user')
  await expect(replies.nth(0).getByTestId('mgch.card')).toBeVisible({ timeout: SHOWN_DEADLINE_MS })
  await expect(replies.nth(1).getByTestId('chat.reply.text')).toHaveText('Hi there.', { timeout: SHOWN_DEADLINE_MS })
  expect(await page.evaluate(() => document.documentElement.classList.contains('dark')), `precondition: the ${theme} theme is applied`).toBe(theme === 'dark')
  const cardTop = await visibleTop(replies.nth(0))
  const cardBox = await boxOf(replies.nth(0).getByTestId('mgch.card'))
  expect(Math.abs(cardTop - cardBox.y), `precondition: the card is the first painted part of its reply (reply top ${cardTop}, card top ${cardBox.y})`).toBeLessThanOrEqual(1)
  const userCard = await boxOf(users.nth(0))
  const userText = await boxOf(users.nth(1))
  const gaps = { card: cardTop - (userCard.y + userCard.height), text: (await visibleTop(replies.nth(1))) - (userText.y + userText.height) }
  await page.close()
  return gaps
}

for (const theme of ['light', 'dark'] as const) {
  test(`MGCH-C-093.5 measure:mgch-reply-spacing ${theme} theme: the space above a reply whose first part is a card equals the space above a text reply, at 1440 and 390 px`, async ({ browser }) => {
    for (const window of WINDOWS) {
      const gaps = await replyGaps(browser, theme, window)
      expect(Math.abs(gaps.card - gaps.text), `MGCH-C-093.5 ${theme} ${window.width} px: gap above the card ${gaps.card} px, above the text ${gaps.text} px`).toBeLessThanOrEqual(1)
    }
  })
}
