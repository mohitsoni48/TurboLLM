import { test, expect, type Page } from '@playwright/test'
import { mockLiveChat } from './fixtures/chat-mocks'

// A reply that is still being written, in a real browser: the daemon runs it, so Stop is what ends it, while a page
// refresh or a lost connection does not. The specs write the reply themselves (fixtures/chat-mocks.ts), so each step
// happens at a known point of it. The Vitest suites cover the same code with `fetch` or chat-api replaced; here the
// page is really reloaded and the connection really breaks.

const composer = (page: Page) => page.getByRole('textbox', { name: 'Message Qwen3 8B' })
const stop = (page: Page) => page.getByRole('button', { name: 'Stop generation' })

async function ask(page: Page, text: string) {
  await composer(page).fill(text)
  await page.getByRole('button', { name: 'Send' }).click()
}

test.describe('Chat: a running reply', () => {
  test('Stop ends the reply, keeps the text so far, and the next message can be sent', async ({ page }) => {
    const chat = await mockLiveChat(page)
    await page.goto(chat.path)

    await ask(page, 'How do tides work?')
    await expect(stop(page)).toBeVisible()
    chat.write('The moon pulls the sea')
    await expect(page.getByText('The moon pulls the sea')).toBeVisible()
    await stop(page).click()

    await expect(stop(page)).toBeHidden()
    expect(chat.stops).toEqual([{ conversationId: 'conv-e2e', messageId: 'msg-reply-2' }])
    await expect(page.getByText('The moon pulls the sea')).toBeVisible()
    await expect(page.getByText('aborted')).toBeVisible()

    await ask(page, 'Go on')
    await expect(stop(page)).toBeVisible()
    chat.write('And the sun helps.')
    await expect(page.getByText('And the sun helps.')).toBeVisible()
    await expect(page.getByText('The moon pulls the sea')).toBeVisible()
    expect(chat.sent).toHaveLength(2)
  })

  test('a page refresh during a reply shows it from its start and follows it to the end', async ({ page }) => {
    const chat = await mockLiveChat(page)
    await page.goto(chat.path)

    await ask(page, 'How do tides work?')
    await expect(stop(page)).toBeVisible()
    chat.write('The moon ')
    await expect(page.getByText('The moon')).toBeVisible()
    await page.reload()

    // The chat's own read has no text yet, so this comes from the reply's stream.
    await expect(page.getByText('The moon')).toBeVisible()
    await expect(stop(page)).toBeVisible()
    expect(chat.attaches).toEqual([''])
    chat.write('pulls the sea.')
    await expect(page.getByText('The moon pulls the sea.', { exact: true })).toBeVisible()

    chat.finish()
    await expect(stop(page)).toBeHidden()
    await expect(page.getByText('The moon pulls the sea.', { exact: true })).toBeVisible()
    await expect(composer(page)).toBeEnabled()
    expect(chat.sent).toHaveLength(1)
  })

  test('a reply whose connection breaks goes on where it left off, with no text lost or doubled', async ({ page }) => {
    const chat = await mockLiveChat(page)
    await page.goto(chat.path)

    await ask(page, 'How do tides work?')
    await expect(stop(page)).toBeVisible()
    chat.write('The moon ')
    await expect(page.getByText('The moon')).toBeVisible()
    chat.drop()
    chat.write('pulls ') // while the page is not connected

    await expect(page.getByText('The moon pulls', { exact: true })).toBeVisible()
    // The page has the meta (0) and the first text (1), so it asks for the rest.
    expect(chat.attaches).toEqual(['?run=msg-reply-2&fromSeq=2'])
    chat.write('the sea.')
    await expect(page.getByText('The moon pulls the sea.', { exact: true })).toBeVisible()
    await expect(stop(page)).toBeVisible()
    expect(chat.sent).toHaveLength(1)
  })
})
