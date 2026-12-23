// flow:errs-chat-import (error-surfacing checks.md), characterisation: a file that is not a chat export shows the
// gallery's invalid text, and a successful import opens the imported chat. Runs the real app at the chat over the
// gallery daemon; the chat files are written from checks.md's descriptions (src/test/errs/chat-import-files.ts).
import { act, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { messageWire } from '../../../test/mgch-chat-daemon'
import { closeGalleryApp, findIn, openGalleryApp } from '../../../test/mggl-app'
import type { GalleryDaemon } from '../../../test/mggl-gallery-daemon'
import { conversationMessages, T0 } from '../../../test/mggl-scenes'
import { galleryText, normalisedText } from '../../../test/mggl-spec'
import { chatFiles, FIXTURE_MESSAGE } from '../../../test/errs/chat-import-files'

vi.setConfig({ testTimeout: 40_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

async function choose(root: HTMLElement, file: File): Promise<void> {
  const input = (await findIn(root, 'chat.import.input')) as HTMLInputElement
  await act(async () => {
    fireEvent.change(input, { target: { files: [file] } })
  })
}

const imports = (d: GalleryDaemon) => d.galleryRequestsTo('POST', /^\/api\/v1\/conversations\/import$/)

describe('ERRS-C-008 characterisation: the chat import', () => {
  it('ERRS-C-008.1 (characterisation) a file that is not a chat export shows the invalid import text', async () => {
    const { tab } = await openGalleryApp('/workspace/chat/A', {}, (d) => {
      d.addChat('A', 'Fox studies', T0, conversationMessages('A', 2))
      d.answerNextImport({ status: 400, body: { error: { code: 'mggl.import.invalid', category: 'invalid', reason: 'invalid' } } })
    })
    await choose(tab.root, chatFiles.notChat())
    await waitFor(async () => expect(normalisedText(await findIn(tab.root, 'mggl.import.result'))).toBe(galleryText('mggl.import.invalid')))
  })

  it('ERRS-C-008.3 (characterisation) a successful import opens the imported chat', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/chat/A', {}, (d) => {
      d.addChat('A', 'Fox studies', T0, conversationMessages('A', 2))
      d.answerNextImport(() => {
        d.addChat('I', 'Imported I', T0 + 9_000_000, [messageWire('I', 'I-m1', 1, 'user', FIXTURE_MESSAGE)])
        return { status: 201, body: { id: 'I', skipped: 0 } }
      })
    })
    await choose(tab.root, chatFiles.present())
    await waitFor(() => expect(imports(daemon)).toHaveLength(1))
    await waitFor(() => expect([...tab.root.querySelectorAll('[data-testid="chat.message"]')].some((m) => (m.textContent ?? '').includes(FIXTURE_MESSAGE))).toBe(true), { timeout: 15_000 })
  })
})
