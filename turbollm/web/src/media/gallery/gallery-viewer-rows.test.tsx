// Every detail in the viewer is labelled (checks.md flow:mggl-viewer-labelled-rows, MGGL-C-066.1 to .4 and .6, and
// a11y:mggl-viewer-rows, MGGL-C-066.5): a description list in which each row is a `mggl.viewer.` label and its value,
// in the spec's order, rows with no value left out, and an item with no chat showing its origin on the Source row.
// Runs the real app at the viewer address over the gallery daemon (plan section 2: viewer-rows.ts, ViewerDetails).
// That each label is drawn (a non-zero box) runs in a real browser (e2e/mggl/mggl-viewer.e2e.ts).
import { closeGalleryApp, findIn, openGalleryApp } from '../../test/mggl-app'
import { waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GalleryDaemon } from '../../test/mggl-gallery-daemon'
import { galleryText, localeCount, normalisedText } from '../../test/mggl-spec'
import { seedChatsAB, seedInOrder } from '../../test/mggl-scenes'

vi.setConfig({ testTimeout: 40_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

const WORKFLOW = { name: 'sdxl-basic', version: '1' }

function seedViewerScene(d: GalleryDaemon): void {
  seedChatsAB(d)
  seedInOrder(d, [
    { id: 'i1', chat: 'B', fields: { prompt: 'a red fox', width: 1024, height: 1024, resolved: { seed: 42, steps: 20 }, workflow: WORKFLOW } },
    { id: 'v1', chat: 'B', type: 'video', fields: { prompt: 'a running otter', width: 1280, height: 720, durationS: 4, resolved: { seed: 42, steps: 20, negative_prompt: 'blurry' }, workflow: WORKFLOW } },
    { id: 'p1', api: true, fields: { prompt: 'api lighthouse', width: 1024, height: 1024, resolved: { seed: 42, steps: 20 }, workflow: WORKFLOW } },
    { id: 'n1', chat: 'B', fields: { prompt: 'a red fox', width: 1024, height: 1024, resolved: {}, workflow: WORKFLOW } },
  ])
}

interface Row {
  label: string
  value: string
  row: HTMLElement
}

async function rowsOf(root: HTMLElement): Promise<Row[]> {
  const details = await findIn(root, 'mggl.viewer.details')
  return within(details)
    .getAllByTestId('mggl.viewer.row')
    .map((row) => {
      const label = within(row).getByTestId('mggl.viewer.label')
      const value = normalisedText(row).slice(normalisedText(label).length).trim()
      return { label: normalisedText(label), value, row }
    })
}

const labels = (...keys: string[]) => keys.map((key) => galleryText(`mggl.viewer.${key}`))

describe('flow:mggl-viewer-labelled-rows', () => {
  it('MGGL-C-066.1 a text to image item from a chat shows exactly the ten labelled rows, the chat by its title', async () => {
    const { tab } = await openGalleryApp('/workspace/media/i1', {}, seedViewerScene)
    const rows = await waitFor(() => rowsOf(tab.root))
    expect(rows.map((row) => row.label)).toEqual(labels('type', 'mode', 'prompt', 'size', 'seed', 'steps', 'workflow', 'chat', 'created', 'file_size'))
    const byLabel = Object.fromEntries(rows.map((row) => [row.label, row]))
    expect(byLabel[galleryText('mggl.viewer.chat')].value).toBe('Trip ideas')
    expect(byLabel[galleryText('mggl.viewer.prompt')].value).toBe('a red fox')
    expect(byLabel[galleryText('mggl.viewer.seed')].value).toBe(localeCount(42))
    expect(byLabel[galleryText('mggl.viewer.type')].value).toBe(galleryText('mggl.type.image'))
    expect(byLabel[galleryText('mggl.viewer.mode')].value).toBe(galleryText('mggl.mode.text_to_image'))
    expect(normalisedText(await findIn(tab.root, 'mggl.viewer.chat'))).toContain('Trip ideas')
  })

  it('MGGL-C-066.2 the size row is labelled Size and holds width by height; no row reads "Aspect ratio or size"', async () => {
    const { tab } = await openGalleryApp('/workspace/media/i1', {}, seedViewerScene)
    const rows = await waitFor(() => rowsOf(tab.root))
    const size = rows.find((row) => row.label === galleryText('mggl.viewer.size'))
    expect(galleryText('mggl.viewer.size')).toBe('Size')
    expect(size?.value).toBe(`${localeCount(1024)} × ${localeCount(1024)}`)
    expect(normalisedText(await findIn(tab.root, 'mggl.viewer'))).not.toContain('Aspect ratio or size')
  })

  it('MGGL-C-066.3 a video with a negative prompt adds labelled Length and Negative prompt rows', async () => {
    const { tab } = await openGalleryApp('/workspace/media/v1', {}, seedViewerScene)
    const rows = await waitFor(() => rowsOf(tab.root))
    expect(rows.map((row) => row.label)).toEqual(labels('type', 'mode', 'prompt', 'negative_prompt', 'size', 'length', 'seed', 'steps', 'workflow', 'chat', 'created', 'file_size'))
    expect(rows.find((row) => row.label === galleryText('mggl.viewer.negative_prompt'))?.value).toBe('blurry')
  })

  it('MGGL-C-066.4 an item made through the API shows its origin on a Source row and has no Chat row', async () => {
    const { tab } = await openGalleryApp('/workspace/media/p1', {}, seedViewerScene)
    const rows = await waitFor(() => rowsOf(tab.root))
    expect(rows.map((row) => row.label)).toEqual(labels('type', 'mode', 'prompt', 'size', 'seed', 'steps', 'workflow', 'origin', 'created', 'file_size'))
    expect(rows.find((row) => row.label === galleryText('mggl.viewer.origin'))?.value).toBe(galleryText('mggl.origin.api'))
    expect(tab.root.querySelector('[data-testid="mggl.viewer.chat"]')).toBeNull()
  })

  it('MGGL-C-066.6 an item recorded without seed or steps has neither row and no unlabelled or empty row', async () => {
    const { tab } = await openGalleryApp('/workspace/media/n1', {}, seedViewerScene)
    const rows = await waitFor(() => rowsOf(tab.root))
    expect(rows.map((row) => row.label)).toEqual(labels('type', 'mode', 'prompt', 'size', 'workflow', 'chat', 'created', 'file_size'))
    for (const row of rows) {
      expect(row.label).not.toBe('')
      expect(row.value).not.toBe('')
    }
  })
})

describe('a11y:mggl-viewer-rows', () => {
  for (const id of ['i1', 'p1']) {
    it(`MGGL-C-066.5 each details row of ${id} is a description term followed by its definition`, async () => {
      const { tab } = await openGalleryApp(`/workspace/media/${id}`, {}, seedViewerScene)
      const details = await findIn(tab.root, 'mggl.viewer.details')
      expect(details.tagName).toBe('DL')
      const rows = within(details).getAllByTestId('mggl.viewer.row')
      expect(within(details).getAllByRole('term')).toHaveLength(rows.length)
      expect(within(details).getAllByRole('definition')).toHaveLength(rows.length)
      for (const row of rows) {
        const [term, definition, ...rest] = [...row.children]
        expect(rest).toEqual([])
        expect(term.tagName).toBe('DT')
        expect(term.getAttribute('data-testid')).toBe('mggl.viewer.label')
        expect(definition.tagName).toBe('DD')
        expect(normalisedText(term)).not.toBe('')
        expect(normalisedText(definition)).not.toBe('')
      }
    })
  }
})
