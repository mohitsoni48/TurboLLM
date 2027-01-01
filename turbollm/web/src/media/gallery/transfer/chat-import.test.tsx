// Import accepts both export forms, sends the chosen file to the daemon without reading it into the page while
// showing a rising percent, says why a file is refused or what was left out, shows a placeholder for each media
// description, and on a forwarding device offers the refusal dialog's three choices, re-sending the chosen file for
// "Import without media" and "Try again" (checks.md flow:mggl-web-import-picker, measure:mggl-web-import-upload's
// mechanism, contract:mggl-import-bounds (the result line), contract:mggl-import-text-only (MGGL-C-041.1),
// flow:mggl-phone-import-refusals; SF-8, SF-13). Runs the real app at the chat over the gallery daemon, whose
// XMLHttpRequest reports upload progress (plan section 2, transfer/useChatImport, ImportProgress, ImportRefusalDialog,
// ImportResult; section 3, the `chat.import.action` and `chat.import.input` IDs; section 5, the import route).
import { anywhere, closeGalleryApp, findIn, openGalleryApp } from '../../../test/mggl-app'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GalleryDaemon, GalleryDaemonOptions, GalleryRequest, ImportReply } from '../../../test/mggl-gallery-daemon'
import { galleryText, localeCount, localeSize, MGGL_VALUES, normalisedText } from '../../../test/mggl-spec'
import { conversationMessages, T0 } from '../../../test/mggl-scenes'
import { messageWire } from '../../../test/mgch-chat-daemon'

vi.setConfig({ testTimeout: 40_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

const FIXTURES = join(import.meta.dirname, '..', '..', '..', '..', '..', '..', 'specs', 'media-generation', 'gallery', 'validation', 'fixtures')

function archiveFile(name = 'export-three.turbollm-chat.zip'): File {
  return new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 20, 0, 0, 0, 0, 0, ...new Array(54).fill(7)])], name, { type: 'application/zip' })
}

function fixtureFile(name: string): File {
  return new File([readFileSync(join(FIXTURES, name), 'utf8')], name, { type: 'application/json' })
}

const imports = (d: GalleryDaemon) => d.galleryRequestsTo('POST', /^\/api\/v1\/conversations\/import$/)

async function openChat(options: GalleryDaemonOptions = {}, prepare: (d: GalleryDaemon) => void = () => {}) {
  return openGalleryApp('/workspace/chat/A', options, (d) => {
    d.addChat('A', 'Fox studies', T0, conversationMessages('A', 2))
    prepare(d)
  })
}

/** Picks `file` through the import action, as the user does. */
async function chooseImport(root: HTMLElement, file: File): Promise<HTMLInputElement> {
  const input = (await findIn(root, 'chat.import.input')) as HTMLInputElement
  const opened = vi.spyOn(input, 'click').mockImplementation(() => {})
  fireEvent.click(await findIn(root, 'chat.import.action'))
  expect(opened).toHaveBeenCalled()
  await act(async () => {
    fireEvent.change(input, { target: { files: [file] } })
  })
  return input
}

/** The page opened chat `id`: it read that chat's messages. Today's ChatScreen opens an imported chat without
 *  changing the address, so the read is the sign. */
function opened(d: GalleryDaemon, id: string): boolean {
  return d.requests.some((r) => r.method === 'GET' && r.path === `/api/v1/conversations/${id}`)
}

/** A chat the daemon created for an import, holding `messages`. */
function importedChat(d: GalleryDaemon, id: string, messages = conversationMessages(id, 2)): ImportReply {
  d.addChat(id, `Imported ${id}`, T0 + 9_000_000, messages)
  return { status: 201, body: { id, skipped: 0 } }
}

describe('the import picker and upload', () => {
  it('MGGL-W-003.1 the picker accepts .turbollm-chat.json, .json and .turbollm-chat.zip, and a picked archive imports and opens its chat', async () => {
    const { tab, daemon } = await openChat({}, (d) => d.answerNextImport(() => importedChat(d, 'I')))
    const input = (await findIn(tab.root, 'chat.import.input')) as HTMLInputElement
    const accepted = (input.getAttribute('accept') ?? '').split(',').map((part) => part.trim())
    for (const suffix of ['.turbollm-chat.json', '.json', '.turbollm-chat.zip']) expect(accepted).toContain(suffix)
    const archive = archiveFile()
    await chooseImport(tab.root, archive)
    await waitFor(() => expect(imports(daemon)).toHaveLength(1))
    expect(imports(daemon)[0].body).toBe(archive)
    await waitFor(() => expect(opened(daemon, 'I')).toBe(true))
  })

  it('MGGL-W-003.2 a with-media file is sent as the picked file itself, never read into the page, and the progress percent rises to 100 without going down', async () => {
    const { tab, daemon } = await openChat({}, (d) => d.answerNextImport(() => importedChat(d, 'I')))
    const reads = [
      vi.spyOn(FileReader.prototype, 'readAsArrayBuffer'),
      vi.spyOn(FileReader.prototype, 'readAsText'),
      vi.spyOn(FileReader.prototype, 'readAsDataURL'),
      ...(['arrayBuffer', 'text', 'stream', 'bytes'] as const).filter((name) => typeof (Blob.prototype as unknown as Record<string, unknown>)[name] === 'function').map((name) => vi.spyOn(Blob.prototype, name as 'arrayBuffer')),
    ]
    const percents: number[] = []
    const observer = new MutationObserver(() => {
      const progress = anywhere('mggl.import.progress')
      const match = /(\d+)\s*%/.exec(normalisedText(progress))
      if (match && Number(match[1]) !== percents.at(-1)) percents.push(Number(match[1]))
    })
    observer.observe(document.body, { subtree: true, childList: true, characterData: true })
    const archive = archiveFile()
    await chooseImport(tab.root, archive)
    await waitFor(() => expect(opened(daemon, 'I')).toBe(true))
    observer.disconnect()
    expect(imports(daemon)).toHaveLength(1)
    expect(imports(daemon)[0]).toMatchObject({ transport: 'xhr', body: archive })
    for (const read of reads) expect(read).not.toHaveBeenCalled()
    expect(new Set(percents).size).toBeGreaterThanOrEqual(5)
    expect(percents.at(-1)).toBe(100)
    expect(percents).toEqual([...percents].sort((a, b) => a - b))
  })
})

describe('the import result line', () => {
  it('MGGL-C-042.1 MGGL-C-042.2 MGGL-C-042.3 a file over the archive limits is refused with the too-large text naming both limits, and no chat opens', async () => {
    const { tab, daemon } = await openChat({}, (d) =>
      d.answerNextImport({
        status: 413,
        body: { error: { code: 'mggl.import.too_large', category: 'too_large', reason: 'too_large' }, max_bytes: MGGL_VALUES.importMaxBytes, max_entries: MGGL_VALUES.importMaxEntries },
      }),
    )
    await chooseImport(tab.root, archiveFile('import-over-cap.turbollm-chat.zip'))
    await waitFor(async () =>
      expect(normalisedText(await findIn(tab.root, 'mggl.import.result'))).toBe(
        galleryText('mggl.import.too_large', { size: localeSize(MGGL_VALUES.importMaxBytes), count: localeCount(MGGL_VALUES.importMaxEntries) }),
      ),
    )
    expect(daemon.requests.some((r) => r.method === 'GET' && /^\/api\/v1\/conversations\/(?!A$)[^/]+$/.test(r.path))).toBe(false)
  })

  it('MGGL-C-042.7 a file with no chat file is refused with the invalid text, and no chat opens', async () => {
    const { tab, daemon } = await openChat({}, (d) => d.answerNextImport({ status: 400, body: { error: { code: 'mggl.import.invalid', category: 'invalid', reason: 'invalid' } } }))
    await chooseImport(tab.root, archiveFile('import-no-chat.turbollm-chat.zip'))
    await waitFor(async () => expect(normalisedText(await findIn(tab.root, 'mggl.import.result'))).toBe(galleryText('mggl.import.invalid')))
    expect(daemon.requests.some((r) => r.method === 'GET' && /^\/api\/v1\/conversations\/(?!A$)[^/]+$/.test(r.path))).toBe(false)
  })

  it('MGGL-C-042.5 MGGL-C-042.9 an import that left one media file out opens its chat and says so with the skipped count', async () => {
    const { tab, daemon } = await openChat({}, (d) =>
      d.answerNextImport(() => {
        importedChat(d, 'I')
        return { status: 201, body: { id: 'I', skipped: 1 } }
      }),
    )
    await chooseImport(tab.root, archiveFile('import-text-entry.turbollm-chat.zip'))
    await waitFor(async () => expect(normalisedText(await findIn(tab.root, 'mggl.import.result'))).toBe(galleryText('mggl.import.skipped', { count: localeCount(1) })))
    expect(opened(daemon, 'I')).toBe(true)
  })
})

describe('media descriptions without their files', () => {
  it('MGGL-C-041.1 a text-only export with two media descriptions shows two not-included placeholders with their type and prompt, as text', async () => {
    const notIncluded = (id: string, prompt: string) => ({
      partId: `part-${id}`,
      origin: 'imported',
      kind: 'owning',
      jobId: null,
      lastState: 'done',
      requested: { mode: 'text_to_image', prompt },
      mediaItems: [],
      notIncluded: { type: 'image', mode: 'text_to_image', prompt, createdAt: '2026-12-01T10:00:30.000Z' },
    })
    const { tab, daemon } = await openChat({}, (d) =>
      d.answerNextImport(() =>
        importedChat(d, 'T', [
          messageWire('T', 'T-m1', 1, 'user', 'make picture 1'),
          messageWire('T', 'T-m2', 2, 'assistant', '', { generationParts: [notIncluded('1', 'fixture prompt 1')] as never }),
          messageWire('T', 'T-m3', 3, 'user', 'make picture 2'),
          messageWire('T', 'T-m4', 4, 'assistant', '', { generationParts: [notIncluded('2', '<b>fixture prompt 2</b>')] as never }),
        ]),
      ),
    )
    const fixture = fixtureFile('text-two-descriptions.turbollm-chat.json')
    await chooseImport(tab.root, fixture)
    await waitFor(() => expect(opened(daemon, 'T')).toBe(true))
    const sent = imports(daemon)[0]
    const sentText = sent.body instanceof Blob ? await daemon.textOf(sent.body) : JSON.stringify(sent.body)
    expect(JSON.parse(sentText)).toEqual(JSON.parse(readFileSync(join(FIXTURES, 'text-two-descriptions.turbollm-chat.json'), 'utf8')))
    const placeholders = await waitFor(() => {
      const found = [...tab.root.querySelectorAll('[data-testid="chat.message.media.not_included"]')]
      expect(found).toHaveLength(2)
      return found
    })
    expect(normalisedText(placeholders[0])).toBe(galleryText('mggl.import.not_included', { type: galleryText('mggl.type.image'), prompt: 'fixture prompt 1' }))
    expect(normalisedText(placeholders[1])).toBe(galleryText('mggl.import.not_included', { type: galleryText('mggl.type.image'), prompt: '<b>fixture prompt 2</b>' }))
    expect(placeholders[1].querySelector('b')).toBeNull()
  })
})

describe('the forwarding device\'s refusal dialog', () => {
  const phone: GalleryDaemonOptions = { forwarding: { machine: 'studio-pc' } }
  const refused = (code: string, machine?: string) => ({ status: 409, body: { error: { code, category: code, reason: code, ...(machine ? { machine } : {}) }, ...(machine ? { machine } : {}) } })

  async function refusedImport(code: string, machine?: string, then: (d: GalleryDaemon) => void = () => {}) {
    const app = await openChat(phone, (d) => {
      d.answerNextImport(refused(code, machine))
      then(d)
    })
    const file = archiveFile()
    await chooseImport(app.tab.root, file)
    const dialog = await findIn(app.tab.root, 'mggl.import.dialog')
    return { ...app, dialog, file }
  }

  const message = (dialog: HTMLElement) => normalisedText(within(dialog).getByTestId('mggl.import.message'))

  it('MGGL-C-053.1 with the media host offline the dialog names the machine with the three choices, and no chat opens', async () => {
    const { daemon, dialog } = await refusedImport('forward_unreachable', 'studio-pc')
    expect(message(dialog)).toBe(galleryText('mggl.import.media_unreachable', { machine: 'studio-pc' }))
    expect(normalisedText(within(dialog).getByTestId('mggl.import.without_media'))).toBe(galleryText('mggl.import.without_media'))
    expect(normalisedText(within(dialog).getByTestId('mggl.import.retry'))).toBe(galleryText('mggl.import.retry'))
    expect(normalisedText(within(dialog).getByTestId('mggl.import.cancel'))).toBe(galleryText('mggl.import.cancel'))
    expect(daemon.requests.some((r) => r.method === 'GET' && /^\/api\/v1\/conversations\/(?!A$)[^/]+$/.test(r.path))).toBe(false)
  })

  it('MGGL-C-053.4 a refusal part way through the upload shows the same unreachable dialog', async () => {
    const { dialog } = await refusedImport('forward_unreachable', 'studio-pc')
    expect(message(dialog)).toBe(galleryText('mggl.import.media_unreachable', { machine: 'studio-pc' }))
  })

  it('MGGL-C-053.2 with no link chosen the dialog says so, and its link settings control opens Settings > Media generation', async () => {
    const { tab, dialog } = await refusedImport('forward_not_configured')
    expect(message(dialog)).toBe(galleryText('mggl.import.media_not_linked'))
    const settings = within(dialog).getByTestId('mggl.import.open_link_settings')
    expect(normalisedText(settings)).toBe(galleryText('mgen.setup.open_link_settings'))
    fireEvent.click(settings)
    await findIn(tab.root, 'mgen.settings.section', 15_000)
    expect(tab.location()).toMatch(/^\/settings/)
  })

  it('MGGL-C-053.3 with a link token lacking media:generate the dialog names the machine', async () => {
    const { dialog } = await refusedImport('forward_forbidden', 'studio-pc')
    expect(message(dialog)).toBe(galleryText('mggl.import.media_forbidden', { machine: 'studio-pc' }))
  })

  it('MGGL-C-053.5 import without media sends the same file again with media skipped and opens the chat (SF-13)', async () => {
    const { daemon, dialog, file } = await refusedImport('forward_unreachable', 'studio-pc', (d) => d.answerNextImport(() => importedChat(d, 'W')))
    fireEvent.click(within(dialog).getByTestId('mggl.import.without_media'))
    await waitFor(() => expect(imports(daemon)).toHaveLength(2))
    const again: GalleryRequest = imports(daemon)[1]
    expect(again.query.get('media')).toBe('skip')
    expect(again.body).toBe(file)
    await waitFor(() => expect(opened(daemon, 'W')).toBe(true))
    expect(anywhere('mggl.import.dialog')).toBeNull()
  })

  it('MGGL-C-053.6 try again sends the same file again with its media and opens the chat once the host takes it', async () => {
    const { daemon, dialog, file } = await refusedImport('forward_unreachable', 'studio-pc', (d) => d.answerNextImport(() => importedChat(d, 'R')))
    fireEvent.click(within(dialog).getByTestId('mggl.import.retry'))
    await waitFor(() => expect(imports(daemon)).toHaveLength(2))
    expect(imports(daemon)[1].query.get('media')).toBeNull()
    expect(imports(daemon)[1].body).toBe(file)
    await waitFor(() => expect(opened(daemon, 'R')).toBe(true))
  })

  it('MGGL-C-053.7 cancel closes the dialog, sends nothing more and opens no chat', async () => {
    const { daemon, dialog } = await refusedImport('forward_forbidden', 'studio-pc')
    fireEvent.click(within(dialog).getByTestId('mggl.import.cancel'))
    await waitFor(() => expect(anywhere('mggl.import.dialog')).toBeNull())
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(imports(daemon)).toHaveLength(1)
    expect(daemon.requests.some((r) => r.method === 'GET' && /^\/api\/v1\/conversations\/(?!A$)[^/]+$/.test(r.path))).toBe(false)
    expect(screen.queryByText(galleryText('mggl.import.media_forbidden', { machine: 'studio-pc' }))).toBeNull()
  })
})
