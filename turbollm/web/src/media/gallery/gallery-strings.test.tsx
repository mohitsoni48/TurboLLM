// Every visible text of the gallery, viewer and dialogs comes from a `mggl.` or `mgen.` string key, and the `{type}`
// word of a tile's name, a delete title and a not-included placeholder comes from `mggl.type.*` (checks.md
// flow:mggl-strings-from-keys, flow:mggl-type-word). Runs the real app under the marker catalogue given through the
// parent's strings provider, which the plan has the gallery's strings plug into (plan section 2, mggl-strings.ts and
// `MgenStringsProvider`), then in English as the control.
import { closeGalleryApp, findIn, gridShows, openGalleryApp, tileOf } from '../../test/mggl-app'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MgenStringsProvider } from '../mgen-strings'
import { messageWire } from '../../test/mgch-chat-daemon'
import { pseudoLocalised, unmarkedText } from '../../test/mgen-spec-strings'
import type { GalleryDaemon } from '../../test/mggl-gallery-daemon'
import { galleryText, markerCatalogue } from '../../test/mggl-spec'
import { conversationMessages, seedChatsAB, seedInOrder, T0 } from '../../test/mggl-scenes'

vi.setConfig({ testTimeout: 60_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

const markers = (app: ReactNode) => <MgenStringsProvider catalogue={markerCatalogue()}>{app}</MgenStringsProvider>

const MONTHS = Array.from({ length: 12 }, (_, month) => [
  new Intl.DateTimeFormat('en-US', { month: 'long' }).format(new Date(2026, month, 1)),
  new Intl.DateTimeFormat('en-US', { month: 'short' }).format(new Date(2026, month, 1)),
]).flat()

/** The words of `surface` (its text and the accessible labels of its parts) outside the markers, once the filled-in
 *  values (`allowed`, numbers, sizes, dates, durations) are taken out. `skip` leaves a subtree out. */
function unmarkedWords(surface: Element, allowed: string[], skip: Element | null = null): string[] {
  const texts: string[] = []
  const walk = (node: Node) => {
    if (node === skip) return
    if (node.nodeType === Node.TEXT_NODE) texts.push(node.textContent ?? '')
    if (node instanceof Element) {
      for (const attribute of ['aria-label', 'title', 'alt']) {
        const value = node.getAttribute(attribute)
        if (value) texts.push(value)
      }
      for (const child of node.childNodes) walk(child)
    }
  }
  walk(surface)
  let rest = unmarkedText(texts.join(' \n '))
  for (const value of [...allowed, ...MONTHS].sort((a, b) => b.length - a.length)) rest = rest.split(value).join(' ')
  rest = rest.replace(/\d+([.,:/-]\d+)*/g, ' ').replace(/\b(kB|MB|GB|AM|PM)\b/g, ' ').replace(/[%·•…,.:;()/|×+\-–—'"“”!?#[\]]/g, ' ')
  return rest.split(/\s+/).filter((word) => word !== '')
}

/** The sidebar beside the gallery: the highest part of `screen` that holds the workspace mode control but not the
 *  grid, which belongs to the chat list, not to the gallery's strings. */
function sidebarWithin(screenElement: Element): Element | null {
  let node: Element | null = screenElement.querySelector('[data-testid="workspace.mode.control"]')
  if (!node) return null
  while (node.parentElement && node.parentElement !== screenElement && !node.parentElement.querySelector('[data-testid="mggl.grid"]')) node = node.parentElement
  return node.parentElement === screenElement || !node.parentElement?.querySelector('[data-testid="mggl.grid"]') ? node : null
}

const ALLOWED = ['Fox studies', 'Trip ideas', 'studio-pc', 'a red fox', 'a running otter', 'blurry', 'sdxl-basic', 'Phone chat']

function seedMarkedScene(d: GalleryDaemon): void {
  seedChatsAB(d)
  seedInOrder(d, [
    { id: 'i1', chat: 'A', fields: { prompt: 'a red fox' } },
    { id: 'v1', chat: 'B', type: 'video', fields: { prompt: 'a running otter', durationS: 4 } },
  ])
}

describe('gallery text comes from string keys', () => {
  it('MGGL-C-061.1 the gallery screen, viewer and delete confirmation show no text outside the string-key markers', async () => {
    const { tab } = await openGalleryApp('/workspace/media', {}, seedMarkedScene, markers)
    await gridShows(tab.root, ['v1', 'i1'])
    const gallery = await findIn(tab.root, 'mggl.screen')
    await waitFor(() => within(gallery).getByTestId('mggl.storage'))
    expect(unmarkedWords(gallery, ALLOWED, sidebarWithin(gallery)), 'mggl.screen').toEqual([])
    fireEvent.click(tileOf(tab.root, 'v1'))
    const viewer = await findIn(tab.root, 'mggl.viewer')
    expect(unmarkedWords(viewer, ALLOWED), 'mggl.viewer').toEqual([])
    fireEvent.click(within(viewer).getByTestId('mggl.viewer.delete'))
    const dialog = await findIn(tab.root, 'mggl.delete.dialog')
    expect(unmarkedWords(dialog, ALLOWED), 'mggl.delete.dialog').toEqual([])
  })

  it('MGGL-C-061.1 the export dialog of a chat with media shows no text outside the markers', async () => {
    const { tab } = await openGalleryApp(
      '/workspace/chat/B',
      {},
      (d) => {
        d.addChat('B', 'Trip ideas', T0, conversationMessages('B', 2))
        d.exportPlans.set('B', { files: 2, bytes: 6_000_000, entries: 3, archive_bytes: 6_002_000, decision: 'allowed' })
      },
      markers,
    )
    const user = userEvent.setup()
    await user.click(await waitFor(() => within(tab.root).getByTitle('Share or export this chat'), { timeout: 15_000 }))
    await user.click(await findIn(tab.root, 'chat.export.action'))
    const dialog = await findIn(tab.root, 'mggl.export.dialog')
    await waitFor(() => within(dialog).getByTestId('mggl.export.include_media_detail'))
    expect(unmarkedWords(dialog, ALLOWED), 'mggl.export.dialog').toEqual([])
  })

  it('MGGL-C-061.1 the import refusal dialog shows no text outside the markers', async () => {
    const { tab } = await openGalleryApp(
      '/workspace/chat/A',
      { forwarding: { machine: 'studio-pc' } },
      (d) => {
        d.addChat('A', 'Fox studies', T0, conversationMessages('A', 2))
        d.answerNextImport({ status: 409, body: { error: { code: 'forward_unreachable', category: 'forward_unreachable', reason: 'x', machine: 'studio-pc' }, machine: 'studio-pc' } })
      },
      markers,
    )
    const input = (await findIn(tab.root, 'chat.import.input')) as HTMLInputElement
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File([new Uint8Array([0x50, 0x4b, 3, 4])], 'export-three.turbollm-chat.zip')] } })
    })
    const dialog = await findIn(tab.root, 'mggl.import.dialog')
    expect(unmarkedWords(dialog, ALLOWED), 'mggl.import.dialog').toEqual([])
  })
})

describe('the type word', () => {
  const imported = (id: string, type: 'image' | 'video', prompt: string) => ({
    partId: `part-${id}`,
    origin: 'imported',
    kind: 'owning',
    jobId: null,
    lastState: 'done',
    requested: { mode: type === 'image' ? 'text_to_image' : 'text_to_video', prompt },
    mediaItems: [],
    notIncluded: { type, mode: type === 'image' ? 'text_to_image' : 'text_to_video', prompt, createdAt: '2026-12-01T10:00:30.000Z' },
  })

  function seedTypeScene(d: GalleryDaemon): void {
    seedChatsAB(d)
    seedInOrder(d, [
      { id: 'i1', chat: 'A', fields: { prompt: 'a red fox' } },
      { id: 'v1', chat: 'A', type: 'video', fields: { prompt: 'a running otter', durationS: 4 } },
    ])
    d.addChat('V2', 'Imported V', T0 + 5000, [
      messageWire('V2', 'V2-m1', 1, 'user', 'make them'),
      messageWire('V2', 'V2-m2', 2, 'assistant', '', { generationParts: [imported('v', 'video', 'a running otter'), imported('i', 'image', 'a red fox')] as never }),
    ])
  }

  for (const [locale, word] of [
    ['markers', (key: string) => pseudoLocalised(galleryText(key))],
    ['en-US', (key: string) => galleryText(key)],
  ] as const) {
    it(`MGGL-C-061.3 (${locale}) the video's tile name, delete title and placeholder use the video word, and the image's three the image word`, async () => {
      const { tab } = await openGalleryApp('/workspace/media', {}, seedTypeScene, locale === 'markers' ? markers : undefined)
      await gridShows(tab.root, ['v1', 'i1'])
      const video = word('mggl.type.video')
      const image = word('mggl.type.image')
      const nameOf = (id: string) => tileOf(tab.root, id).getAttribute('aria-label') ?? normalisedAccessibleName(tileOf(tab.root, id))
      expect(nameOf('v1')).toContain(video)
      expect(nameOf('i1')).toContain(image)
      expect(nameOf('i1')).not.toContain(video)
      for (const [id, expected, other] of [['v1', video, image], ['i1', image, video]] as const) {
        fireEvent.click(tileOf(tab.root, id))
        const viewer = await findIn(tab.root, 'mggl.viewer')
        fireEvent.click(within(viewer).getByTestId('mggl.viewer.delete'))
        const title = within(await findIn(tab.root, 'mggl.delete.dialog')).getByTestId('mggl.delete.title').textContent ?? ''
        expect(title).toContain(expected)
        expect(title).not.toContain(other)
        fireEvent.click(within(await findIn(tab.root, 'mggl.delete.dialog')).getByTestId('mggl.delete.cancel'))
        await waitFor(() => expect(document.querySelector('[data-testid="mggl.delete.dialog"]')).toBeNull())
        fireEvent.click(within(viewer).getByTestId('mggl.viewer.close'))
      }
      await tab.navigateTo('/workspace/chat/V2')
      const placeholders = await waitFor(() => {
        const found = [...tab.root.querySelectorAll('[data-testid="chat.message.media.not_included"]')]
        expect(found).toHaveLength(2)
        return found.map((element) => element.textContent ?? '')
      })
      expect(placeholders[0]).toContain(video)
      expect(placeholders[1]).toContain(image)
      expect(placeholders[1]).not.toContain(video)
    })
  }
})

function normalisedAccessibleName(element: Element): string {
  const labelledBy = element.getAttribute('aria-labelledby')
  if (labelledBy) return labelledBy.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ')
  return element.textContent ?? ''
}
