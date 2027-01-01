// flow:mgch-markdown-image-sources, DOM half (MGCH-C-095.1 to .5): in a chat reply a markdown image whose source is not
// an absolute http or https URL becomes its alt text as plain text, or nothing for an empty alt, so no element that
// loads a URL exists; an absolute https image renders as today. Owner's answer MGCH-R20-SF-5: chat replies only, so this
// renders the real app at a chat holding such replies. The browser half (requests and DNS) is web/e2e/mgch/.
import { closeChatApp, openChatApp } from '../../test/mgch-chat-app'
import { screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { messageWire } from '../../test/mgch-chat-daemon'
import { CHAT_ID, chatShows, installCardRoutes, REPLY_ID, USER_ID } from '../../test/mgch-card-scene'

vi.setConfig({ testTimeout: 30_000 })

afterEach(() => {
  closeChatApp()
})

/** Elements that load a URL (checks.md countLoaders), and any element whose inline style sets a background image. */
const LOADERS = 'img, picture source, video, audio, object, embed, iframe, frame'

async function openReply(content: string): Promise<HTMLElement> {
  await openChatApp(`/chat/${CHAT_ID}`, {}, (d) => {
    installCardRoutes(d)
    d.addConversation(CHAT_ID, [messageWire(CHAT_ID, USER_ID, 1, 'user', 'show me'), messageWire(CHAT_ID, REPLY_ID, 2, 'assistant', content, { stats: { aborted: false } })])
  })
  await chatShows('show me')
  const reply = screen.getAllByTestId('chat.message.assistant').at(-1)
  if (!reply) throw new Error('no chat.message.assistant shown')
  return reply
}

function countLoaders(scope: HTMLElement): number {
  const styled = [...scope.querySelectorAll<HTMLElement>('[style]')].filter((element) => /url\(/i.test(element.style.backgroundImage))
  return scope.querySelectorAll(LOADERS).length + styled.length
}

function replyText(reply: HTMLElement): string {
  return (within(reply).queryAllByTestId('chat.reply.text').map((element) => element.textContent ?? '').join('') || (reply.textContent ?? '')).replace(/\s+/g, ' ').trim()
}

describe('markdown images in a chat reply', () => {
  it('MGCH-C-095.1 vector:mgch_markdown_image/mi-001 ![Cat on Beach](media-items.abc) shows "Cat on Beach" as plain text and no element that loads a URL', async () => {
    const reply = await openReply('![Cat on Beach](media-items.abc)')

    expect(countLoaders(reply), 'elements loading a URL').toBe(0)
    expect(replyText(reply)).toContain('Cat on Beach')
  })

  it('MGCH-C-095.2 vector:mgch_markdown_image/mi-002 ![cat](images/cat.png) shows no image', async () => {
    const reply = await openReply('![cat](images/cat.png)')

    expect(countLoaders(reply), 'elements loading a URL').toBe(0)
    expect(reply.innerHTML, 'no element names the relative source').not.toContain('images/cat.png')
  })

  it('MGCH-C-095.3 vector:mgch_markdown_image/mi-003 an image with a data URI source shows its alt text and no image', async () => {
    const reply = await openReply('![cat](data:image/png;base64,iVBORw0KGgo=)')

    expect(countLoaders(reply), 'elements loading a URL').toBe(0)
    expect(replyText(reply)).toContain('cat')
  })

  it('MGCH-C-095.4 vector:mgch_markdown_image/mi-004 ![cat](https://example.com/cat.png) renders as an image, as today', async () => {
    const reply = await openReply('![cat](https://example.com/cat.png)')

    const images = reply.querySelectorAll('img')
    expect(images, 'one image').toHaveLength(1)
    expect(images[0].getAttribute('src')).toBe('https://example.com/cat.png')
  })

  it('MGCH-C-095.5 vector:mgch_markdown_image/mi-005 "before ![](media-items.abc) after" shows nothing in the image\'s place', async () => {
    const reply = await openReply('before ![](media-items.abc) after')

    expect(countLoaders(reply), 'elements loading a URL').toBe(0)
    expect(replyText(reply)).toBe('before after')
  })

  for (const { id, src, alt } of [
    { id: 'mi-007', src: '/api/v1/media/items/abc/file', alt: 'cat' },
    { id: 'mi-008', src: '//example.com/cat.png', alt: 'cat' },
    { id: 'mi-009', src: 'file:///etc/hosts', alt: 'hosts' },
    { id: 'mi-012', src: 'blob:https://example.com/0b1c', alt: 'cat' },
  ]) {
    it(`MGCH-C-095 vector:mgch_markdown_image/${id} negative: ${src} is shown as its alt text and loads nothing`, async () => {
      const reply = await openReply(`![${alt}](${src})`)

      expect(countLoaders(reply), 'elements loading a URL').toBe(0)
      expect(replyText(reply)).toContain(alt)
    })
  }
})
