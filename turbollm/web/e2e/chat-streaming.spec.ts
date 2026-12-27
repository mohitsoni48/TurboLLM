import { test, expect } from '@playwright/test'
import { mockChatTurn } from './fixtures/chat-mocks'

// Chat in a real browser: a sent message's reply arrives as the daemon's SSE frames, and the page
// reads them with the browser's own fetch stream (chat-api.ts sendMessage → sse.ts), which the
// Vitest suites replace with a mocked chat-api module. The reply stream is held open after its text
// (fixtures/chat-mocks.ts), so the reply text checked before `finish()` can only have come from the
// SSE frames: no conversation read is answered until the turn ends. Only the status poll and the
// one chat's conversation routes are mocked.

const COMPOSER = { name: 'Message Qwen3 8B' }

test.describe('Chat streaming', () => {
  test('a sent message gets the streamed reply, and the composer is ready for the next one', async ({ page }) => {
    const turn = await mockChatTurn(page, { kind: 'done', deltas: ['The capital ', 'of France ', 'is Paris.'] })
    await page.goto('/workspace/chat')

    const composer = page.getByRole('textbox', COMPOSER)
    await composer.fill('What is the capital of France?')
    await page.getByRole('button', { name: 'Send' }).click()

    // Still streaming: the reply on screen is the SSE deltas, joined.
    await expect(page.getByText('The capital of France is Paris.')).toBeVisible()

    turn.finish()
    await expect(page.getByText('What is the capital of France?')).toBeVisible()
    await expect(page.getByText('The capital of France is Paris.')).toBeVisible()
    await expect(composer).toBeEnabled()
    await expect(composer).toHaveValue('')
  })

  test('an error frame part-way through the reply shows its message, and the composer is usable again', async ({ page }) => {
    const failure = 'The engine stopped while generating the reply.'
    const turn = await mockChatTurn(page, { kind: 'error', deltas: ['Here is the first part'], code: 'engine_stopped', message: failure })
    await page.goto('/workspace/chat')

    const composer = page.getByRole('textbox', COMPOSER)
    await composer.fill('Tell me a long story.')
    await page.getByRole('button', { name: 'Send' }).click()

    // Still streaming: the partial reply on screen is the SSE delta.
    await expect(page.getByText('Here is the first part')).toBeVisible()

    turn.finish()
    await expect(page.getByText(failure)).toBeVisible()
    // The daemon keeps what was generated before the failure, so the partial reply stays on screen.
    await expect(page.getByText('Here is the first part')).toBeVisible()
    await expect(composer).toBeEnabled()
    await composer.fill('Try again')
    await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled()
  })

  test('saves the first reply on screen before a slow mid-turn conversation read comes back', async ({ page }) => {
    await page.route('**/api/v1/events', (route) => route.abort())
    const answer = 'The conversation kept this reply.'
    const turn = await mockChatTurn(page, { kind: 'done', deltas: [answer] }, { holdStaleFirstRead: true })
    await page.goto('/workspace/chat')

    const composer = page.getByRole('textbox', COMPOSER)
    await composer.fill('Can you reply before that read returns?')
    await page.getByRole('button', { name: 'Send' }).click()
    await turn.firstReadStarted
    await expect(page.getByText(answer)).toBeVisible()

    turn.finish()
    await expect(page.getByText('Can you reply before that read returns?')).toBeVisible({ timeout: 3000 })
    await expect(page.getByText(answer)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Send' })).toBeVisible()
    const staleRead = page.waitForResponse(async (response) => response.url().endsWith('/api/v1/conversations/conv-e2e')
      && response.request().method() === 'GET' && Boolean((await response.json()).runningReplyId))
    turn.releaseFirstRead()
    await staleRead
    await expect(page.getByText(answer)).toBeVisible()
    await expect(composer).toBeEnabled()
  })
})
