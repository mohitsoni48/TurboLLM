import { test, expect, type Page } from '@playwright/test'
import { mockLiveChat, type LiveChat } from './fixtures/chat-mocks'

// The versions of one reply, in a real browser: Regenerate keeps the old reply as a version, and the ‹ 1/2 › switcher
// shows any of them, with the messages that followed it. The daemon's own tests (src/chat/branching.test.ts) cover how
// versions are stored; these cover what the page asks for and shows.

const composer = (page: Page) => page.getByRole('textbox', { name: 'Message Qwen3 8B' })
const stop = (page: Page) => page.getByRole('button', { name: 'Stop generation' })
const regenerate = (page: Page) => page.getByRole('button', { name: 'Regenerate' })
const previous = (page: Page) => page.getByRole('button', { name: 'Previous version' })
const next = (page: Page) => page.getByRole('button', { name: 'Next version' })

async function ask(page: Page, text: string) {
  await composer(page).fill(text)
  await page.getByRole('button', { name: 'Send' }).click()
}

/** Writes the reply that was just asked for, to its end. */
async function reply(page: Page, chat: LiveChat, text: string) {
  await expect(stop(page)).toBeVisible()
  chat.write(text)
  chat.finish()
  await expect(stop(page)).toBeHidden()
  await expect(page.getByText(text)).toBeVisible()
}

test.describe('Chat: versions of a reply', () => {
  test('Regenerate writes a new reply in place of the one shown and keeps the old ones as versions', async ({ page }) => {
    const chat = await mockLiveChat(page)
    await page.goto(chat.path)
    await ask(page, 'How do tides work?')
    await reply(page, chat, 'The moon pulls the sea.')
    await expect(previous(page)).toBeHidden()

    await regenerate(page).click()
    await expect(stop(page)).toBeVisible()
    chat.write('Gravity does ')
    await expect(page.getByText('Gravity does')).toBeVisible()
    await expect(page.getByText('The moon pulls the sea.')).toBeHidden()
    chat.write('it.')
    chat.finish()
    await expect(stop(page)).toBeHidden()

    await expect(page.getByText('Gravity does it.', { exact: true })).toBeVisible()
    await expect(page.getByText('2/2')).toBeVisible()
    await expect(next(page)).toBeDisabled()
    // One request, which names the reply it replaces, and the question is not sent again.
    expect(chat.continues).toEqual([{ regenerate: true, messageId: 'msg-reply-2' }])
    expect(chat.sent).toHaveLength(1)

    await previous(page).click()
    await expect(page.getByText('1/2')).toBeVisible()
    await expect(page.getByText('The moon pulls the sea.')).toBeVisible()
    await expect(page.getByText('Gravity does it.')).toBeHidden()
    await expect(previous(page)).toBeDisabled()

    // From the first version: the page already has a list of two, which this makes out of date.
    await regenerate(page).click()
    await reply(page, chat, 'The sea has two bulges.')
    await expect(page.getByText('3/3')).toBeVisible()
    await expect(page.getByText('The moon pulls the sea.')).toBeHidden()
    expect(chat.continues).toHaveLength(2)
  })

  test('switching versions takes the later messages with it, and the next question follows the version shown', async ({ page }) => {
    const chat = await mockLiveChat(page)
    await page.goto(chat.path)
    await ask(page, 'How do tides work?')
    await reply(page, chat, 'The moon pulls the sea.')
    await regenerate(page).click()
    await reply(page, chat, 'Gravity does it.')
    await ask(page, 'And the sun?')
    await reply(page, chat, 'It helps a little.')

    await previous(page).click()
    await expect(page.getByText('The moon pulls the sea.')).toBeVisible()
    await expect(page.getByText('And the sun?')).toBeHidden()
    await expect(page.getByText('It helps a little.')).toBeHidden()
    await expect(page.getByText('How do tides work?')).toBeVisible()

    await ask(page, 'How often?')
    await reply(page, chat, 'Twice a day.')
    await expect(page.getByText('The moon pulls the sea.')).toBeVisible()

    await next(page).click()
    await expect(page.getByText('Gravity does it.')).toBeVisible()
    await expect(page.getByText('And the sun?')).toBeVisible()
    await expect(page.getByText('It helps a little.')).toBeVisible()
    await expect(page.getByText('How often?')).toBeHidden()
    await expect(page.getByText('Twice a day.')).toBeHidden()
  })
})
