// The chat filter looks and lines up like the app's other controls (checks.md flow:mggl-chat-filter-look,
// MGGL-C-064.1, .2, .3, .5; MGGL-C-111) in every cell of the layout matrix, and its open list passes an automated
// accessibility scan (a11y:mggl-chat-filter-keyboard, MGGL-C-064.4; the keyboard steps run in
// src/media/gallery/gallery-chat-filter.test.tsx). Chrome over a real daemon.
import { expect, type Page, test } from '@playwright/test'
import { accessibilityViolations, boxOf, CELLS, cell, openIn, seed, styleOf, textEllipsised, textFits } from './mggl-layout'

const LONG_TITLE = `Long ${'abcdefghijklmnopqrstuvw'.repeat(5)}`

async function seedFilterChats(): Promise<void> {
  await seed({ chat: 'Fox studies', items: [{ name: 'band-1024x1024.png', type: 'image' }] })
  await seed({ chat: 'Trip ideas', items: [{ name: 'band-2048x1024.png', type: 'image' }] })
  await seed({ chat: LONG_TITLE, items: [{ name: 'band-768x1344.png', type: 'image' }] })
}

async function chooseChat(page: Page, title: string): Promise<void> {
  await page.getByTestId('mggl.filter.chat').click()
  await page.getByTestId('mggl.filter.chat.list').getByTestId('mggl.filter.chat.option').filter({ hasText: title }).first().click()
  await expect(page.getByTestId('mggl.filter.chat.list')).toHaveCount(0)
}

test.beforeAll(seedFilterChats)

test('MGGL-C-064.1 MGGL-C-064.2 MGGL-C-064.3 MGGL-C-064.5 MGGL-C-111 in every cell the chat filter shares the type control\'s tokens, height and centre line, its list is themed and marks the choice, and a long title is cut only when closed', async ({ page }) => {
  const colours: Record<string, string> = {}
  for (const layout of CELLS) {
    await openIn(page, layout, '/workspace/media')
    const chat = page.getByTestId('mggl.filter.chat')
    const type = page.getByTestId('mggl.filter.type')
    await expect(chat).toBeVisible({ timeout: 30_000 })
    const chatStyle = await styleOf(chat)
    const typeStyle = await styleOf(type)
    expect({ border: chatStyle.borderColor, background: chatStyle.backgroundColor, text: chatStyle.color, radius: chatStyle.radius }, `${layout.name} MGGL-C-064.1 tokens`).toEqual({
      border: typeStyle.borderColor,
      background: typeStyle.backgroundColor,
      text: typeStyle.color,
      radius: typeStyle.radius,
    })
    expect(chatStyle.appearance, `${layout.name} MGGL-C-064.1 no native select`).toBe('none')
    expect(await chat.evaluate((element) => element.tagName), `${layout.name} MGGL-C-064.1 not the platform select`).not.toBe('SELECT')
    colours[layout.name] = `${chatStyle.borderColor} ${chatStyle.backgroundColor} ${chatStyle.color}`

    const chatBox = await boxOf(chat)
    const typeBox = await boxOf(type)
    expect(Math.abs(chatBox.height - typeBox.height), `${layout.name} MGGL-C-064.2 same height`).toBeLessThanOrEqual(0.5)
    expect(Math.abs(chatBox.y + chatBox.height / 2 - (typeBox.y + typeBox.height / 2)), `${layout.name} MGGL-C-064.2 centres`).toBeLessThanOrEqual(1)

    await page.getByTestId('mggl.tile.menu').first().click()
    const menuStyle = await styleOf(page.getByTestId('mggl.tile.menu.list'))
    await page.keyboard.press('Escape')
    await chooseChat(page, 'Trip ideas')
    await chat.click()
    const list = page.getByTestId('mggl.filter.chat.list')
    const listStyle = await styleOf(list)
    expect({ background: listStyle.backgroundColor, text: listStyle.color }, `${layout.name} MGGL-C-064.3 themed list`).toEqual({ background: menuStyle.backgroundColor, text: menuStyle.color })
    const chosen = list.getByTestId('mggl.filter.chat.option').filter({ hasText: 'Trip ideas' })
    await expect(chosen, `${layout.name} MGGL-C-064.3 the choice is marked`).toHaveAttribute('aria-checked', 'true')
    const long = list.getByTestId('mggl.filter.chat.option').filter({ hasText: LONG_TITLE.slice(0, 20) }).first()
    expect(await textFits(long), `${layout.name} MGGL-C-064.5 the whole title in the list`).toBe(true)
    await long.click()
    await expect(list).toHaveCount(0)
    expect(await textEllipsised(chat), `${layout.name} MGGL-C-064.5 the long title ends in an ellipsis when closed`).toBe(true)
    const closed = await boxOf(chat)
    expect(closed.x + closed.width, `${layout.name} MGGL-C-064.5 the closed control stays in the window`).toBeLessThanOrEqual(layout.width)
  }
  for (const size of ['1440', '820', '390']) {
    expect(colours[`${size}-dark`], `${size} MGGL-C-064.1 negative: the dark theme's colours differ`).not.toBe(colours[`${size}-light`])
  }
})

test('MGGL-C-064.4 the chat filter is named Chat with its value, and its open list passes an accessibility scan', async ({ page }) => {
  await openIn(page, cell('1440-light'), '/workspace/media')
  const chat = page.getByTestId('mggl.filter.chat')
  await expect(chat).toBeVisible({ timeout: 30_000 })
  const snapshot = await chat.ariaSnapshot()
  expect(snapshot).toContain('Chat')
  expect(snapshot).toContain('All chats')
  await chat.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('mggl.filter.chat.list')).toBeVisible()
  expect(await accessibilityViolations(page, '[data-testid="mggl.filter.chat.list"]')).toEqual([])
})
