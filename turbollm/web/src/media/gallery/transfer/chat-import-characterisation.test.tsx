// Characterisation before refactor R4 (plan section 2): what ChatScreen's JSON import does today, which the
// extraction into transfer/useChatImport must keep. A picked .turbollm-chat.json file is imported and its chat opens,
// and when the file names a model this machine does not have, the model-mismatch banner shows. Transport-agnostic:
// it does not care whether the file goes by fetch or by XMLHttpRequest, or which input element takes it, only that
// the file input accepts .turbollm-chat.json. Runs the real app over the gallery daemon, whose import route takes
// either transport.
import { act, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeGalleryApp, openGalleryApp } from '../../../test/mggl-app'
import type { GalleryDaemon } from '../../../test/mggl-gallery-daemon'
import { conversationMessages, T0 } from '../../../test/mggl-scenes'

vi.setConfig({ testTimeout: 40_000 })

// jsdom 25 has no Blob.text(), which every browser the web UI supports has; today's import reads the file with it.
const hadText = typeof Blob.prototype.text === 'function'
beforeEach(() => {
  if (hadText) return
  Object.defineProperty(Blob.prototype, 'text', {
    configurable: true,
    value(this: Blob) {
      return new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(reader.error)
        reader.readAsText(this)
      })
    },
  })
})

afterEach(() => {
  closeGalleryApp()
  if (!hadText) Reflect.deleteProperty(Blob.prototype, 'text')
  vi.restoreAllMocks()
})

function chatFile(model: string): File {
  const exported = {
    format: 'turbollm-chat',
    version: 1,
    title: 'Exported fox chat',
    model,
    messages: [
      { role: 'user', content: 'hello fox' },
      { role: 'assistant', content: 'hello human' },
    ],
  }
  return new File([JSON.stringify(exported)], 'fox.turbollm-chat.json', { type: 'application/json' })
}

/** The page opened chat `id`: it read that chat's messages. */
function opened(daemon: GalleryDaemon, id: string): boolean {
  return daemon.requests.some((r) => r.method === 'GET' && r.path === `/api/v1/conversations/${id}`)
}

async function pick(root: HTMLElement, file: File): Promise<void> {
  const input = await waitFor(
    () => {
      const found = root.querySelector<HTMLInputElement>('input[type="file"][accept*=".turbollm-chat.json"]')
      if (!found) throw new Error('no chat import input')
      return found
    },
    { timeout: 15_000 },
  )
  await act(async () => {
    fireEvent.change(input, { target: { files: [file] } })
  })
}

describe('R4 characterisation: importing a chat file', () => {
  it('a picked .turbollm-chat.json file is imported once and its chat opens', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/chat/A', {}, (d) => d.addChat('A', 'Fox studies', T0, conversationMessages('A', 2)))
    await pick(tab.root, chatFile('gemma-27b'))
    await waitFor(() => expect(daemon.galleryRequestsTo('POST', /^\/api\/v1\/conversations\/import$/)).toHaveLength(1))
    await waitFor(() => expect(opened(daemon, 'imported-1')).toBe(true))
  })

  it('a file naming a model this machine does not have shows the model-mismatch banner with that model', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/chat/A', {}, (d) => d.addChat('A', 'Fox studies', T0, conversationMessages('A', 2)))
    await pick(tab.root, chatFile('missing-model-x'))
    await waitFor(() => expect(opened(daemon, 'imported-1')).toBe(true))
    await waitFor(() => {
      const banner = [...tab.root.querySelectorAll('span')].find((span) => (span.textContent ?? '').includes('is not available on this machine'))
      expect(banner?.textContent ?? '').toContain('missing-model-x')
    })
  })
})
