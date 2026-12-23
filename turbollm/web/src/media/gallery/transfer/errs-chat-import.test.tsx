// flow:errs-chat-import (error-surfacing checks.md): a chat file that is not valid JSON is still sent and shows no
// model-mismatch banner, while the positive control naming a model this machine lacks shows it, found by its test
// hook `chat.import.model_mismatch` (test-ids.json; a hook only, added by the implementer); and with the file read
// for its model failing unexpectedly (TypeError `errs forced`), the import is still sent and the chat opens, no
// rejection is left unhandled, and exactly one console line at warning level names the import and `errs forced`
// (errs_warn_lines wl-007; wl-008 fails an error-level line).
import { act, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { messageWire } from '../../../test/mgch-chat-daemon'
import { closeGalleryApp, findIn, openGalleryApp } from '../../../test/mggl-app'
import type { GalleryDaemon } from '../../../test/mggl-gallery-daemon'
import { conversationMessages, T0 } from '../../../test/mggl-scenes'
import { captureConsole, chatFiles, FIXTURE_MESSAGE, judgeConsole } from '../../../test/errs/chat-import-files'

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
const banner = (root: HTMLElement) => root.querySelector('[data-testid="chat.import.model_mismatch"]')
const messageShown = (root: HTMLElement) => [...root.querySelectorAll('[data-testid="chat.message"]')].some((m) => (m.textContent ?? '').includes(FIXTURE_MESSAGE))

function answerWithChat(d: GalleryDaemon, id: string): void {
  d.answerNextImport(() => {
    d.addChat(id, `Imported ${id}`, T0 + 9_000_000, [messageWire(id, `${id}-m1`, 1, 'user', FIXTURE_MESSAGE)])
    return { status: 201, body: { id, skipped: 0 } }
  })
}

describe('ERRS-C-008 the chat import', () => {
  it('ERRS-C-008.2 a chat file that is not valid JSON is still sent and shows no model-mismatch banner, while a file naming a model this machine lacks shows it', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/chat/A', {}, (d) => {
      d.addChat('A', 'Fox studies', T0, conversationMessages('A', 2))
      answerWithChat(d, 'B')
    })
    await choose(tab.root, chatFiles.broken())
    await waitFor(() => expect(imports(daemon)).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 2000))
    expect(banner(tab.root), 'no mismatch banner for the broken file').toBeNull()

    answerWithChat(daemon, 'V')
    await choose(tab.root, chatFiles.valid())
    await waitFor(() => expect(messageShown(tab.root)).toBe(true), { timeout: 15_000 })
    await waitFor(() => expect(banner(tab.root), 'positive control: the chat.import.model_mismatch banner shows').not.toBeNull(), { timeout: 5000 })
  })

  it('ERRS-C-008.4 ERRS-W-001.2 with the file read for its model failing unexpectedly, the import is still sent, the chat opens, no rejection is unhandled and one console warning names the import and the error', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/chat/A', {}, (d) => {
      d.addChat('A', 'Fox studies', T0, conversationMessages('A', 2))
      answerWithChat(d, 'P')
    })
    const capture = captureConsole()
    const readAsText = FileReader.prototype.readAsText
    try {
      FileReader.prototype.readAsText = function failing() {
        throw new TypeError('errs forced')
      }
      await choose(tab.root, chatFiles.present())
      await waitFor(() => expect(imports(daemon)).toHaveLength(1))
      FileReader.prototype.readAsText = readAsText
      await waitFor(() => expect(messageShown(tab.root)).toBe(true), { timeout: 15_000 })
      await new Promise((resolve) => setTimeout(resolve, 200))
    } finally {
      FileReader.prototype.readAsText = readAsText
      capture.restore()
    }
    expect(capture.rejections.map(String), 'no unhandled rejection').toEqual([])
    expect(judgeConsole(capture.lines, ['chat import', 'errs forced'], 1), `console lines: ${JSON.stringify(capture.lines.filter((l) => l.text.includes('errs forced')))}`).toEqual([])
  })
})
