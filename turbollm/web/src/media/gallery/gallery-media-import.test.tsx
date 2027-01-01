// Media's list toolbar holds the same controls as Chat's, Import included (MGGL-W-005.3; owner decision SF-1: Media's
// Import behaves as Chat's and opens the imported chat when done). Runs the real app at `/workspace/media` over the
// gallery daemon (plan section 2: WorkspaceTwoColumnShell passes `onImport` and hosts the import input and
// `useChatImport`; R26-R2, one import input). The toolbar's layout runs in a real browser
// (e2e/mggl/mggl-sidebar.e2e.ts).
import { closeGalleryApp, findIn, openGalleryApp } from '../../test/mggl-app'
import { act, fireEvent, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GalleryDaemon } from '../../test/mggl-gallery-daemon'
import { galleryText, localeCount, normalisedText } from '../../test/mggl-spec'
import { conversationMessages, seedChatsAB, seedInOrder, T0 } from '../../test/mggl-scenes'

vi.setConfig({ testTimeout: 40_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

const ACCEPTED = ['.turbollm-chat.json', '.json', '.turbollm-chat.zip']

function seedMedia(d: GalleryDaemon): void {
  seedChatsAB(d)
  seedInOrder(d, [{ id: 'a1', chat: 'A' }])
}

/** The Import control: beside the search field, or inside More actions when the toolbar is too narrow for it. */
async function importAction(root: HTMLElement): Promise<HTMLElement> {
  const direct = root.querySelector<HTMLElement>('[data-testid="chat.import.action"]')
  if (direct) return direct
  await userEvent.setup().click(await findIn(root, 'mggl.sidebar.more'))
  return findIn(root, 'chat.import.action')
}

async function importFromMedia(root: HTMLElement, file: File): Promise<void> {
  const input = (await findIn(root, 'chat.import.input')) as HTMLInputElement
  const opened = vi.spyOn(input, 'click').mockImplementation(() => {})
  await userEvent.setup().click(await importAction(root))
  expect(opened).toHaveBeenCalledTimes(1)
  await act(async () => {
    fireEvent.change(input, { target: { files: [file] } })
  })
}

const archive = () => new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 20, 0, 0, 0])], 'export-three.turbollm-chat.zip', { type: 'application/zip' })

describe('Import in Media', () => {
  it('MGGL-W-005.3 SF-1 Media offers Import with the same picker as Chat', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, seedMedia)
    await findIn(tab.root, 'mggl.screen')
    await importAction(tab.root)
    const input = (await findIn(tab.root, 'chat.import.input')) as HTMLInputElement
    const accepted = (input.getAttribute('accept') ?? '').split(',').map((part) => part.trim())
    expect(accepted.sort()).toEqual([...ACCEPTED].sort())
  })

  it('MGGL-W-005.3 MGGL-W-003.1 SF-1 a file imported from Media opens the imported chat when done', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedMedia(d)
      d.answerNextImport(() => {
        d.addChat('I', 'Imported I', T0 + 9_000_000, conversationMessages('I', 2))
        return { status: 201, body: { id: 'I', skipped: 0 } }
      })
    })
    await findIn(tab.root, 'mggl.screen')
    await importFromMedia(tab.root, archive())
    await waitFor(() => expect(tab.location().split('?')[0]).toBe('/workspace/chat/I'), { timeout: 15_000 })
    await findIn(tab.root, 'chat.screen', 15_000)
    expect(daemon.galleryRequestsTo('POST', /^\/api\/v1\/conversations\/import$/)).toHaveLength(1)
  })

  it('MGGL-W-005.3 SF-1 an import from Media that left one media file out says so, as Chat does', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, (d) => {
      seedMedia(d)
      d.answerNextImport(() => {
        d.addChat('I', 'Imported I', T0 + 9_000_000, conversationMessages('I', 2))
        return { status: 201, body: { id: 'I', skipped: 2 } }
      })
    })
    await findIn(tab.root, 'mggl.screen')
    await importFromMedia(tab.root, archive())
    await waitFor(async () => expect(normalisedText(await findIn(tab.root, 'mggl.import.result', 15_000))).toBe(galleryText('mggl.import.skipped', { count: localeCount(2) })))
  })
})
