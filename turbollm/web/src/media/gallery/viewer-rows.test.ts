// Every detail in the viewer is labelled (MGGL-C-066, MGGL-C-109): each row is a `mggl.viewer.` label key and the
// item's value, in the spec's order, a row with no value left out, and an item with no chat showing its origin on the
// Source row instead of a Chat row. Vector mggl_viewer_rows against viewer-rows.ts (plan section 2, new modules).
//
// Interface this test fixes for the implementer:
//   viewerRows(item: GalleryItem): { labelKey: string; value: ViewerValue }[]
// with values as the record gives them, unformatted (ViewerDetails formats them for the locale): the type and mode as
// their string keys (`mggl.type.image`, `mggl.mode.text_to_image`), size as `{ width, height }`, length, seed, steps
// and file size as numbers, workflow as `{ name, version }`, the chat as its title, the origin as `{ key }` (plus
// `device` when forwarded), created as the record's epoch milliseconds.
import type { GalleryItem } from '@contract/media-gallery'
import { describe, expect, it } from 'vitest'
import { galleryVectorName, loadGalleryVectors } from '../../test/mggl-vectors'
import { viewerRows } from './viewer-rows'

interface RowsInput {
  type: 'image' | 'video'
  mode: string
  prompt: string
  negative_prompt: string | null
  width: number | null
  height: number | null
  duration_s: number | null
  seed: number | null
  steps: number | null
  workflow: { name: string; version: string } | null
  chat_title: string | null
  origin: 'chat' | 'api' | 'forwarded'
  device: string | null
  created: string
  bytes: number
}

const vectors = loadGalleryVectors<RowsInput, { rows: Record<string, unknown> }>('mggl_viewer_rows')

/** The gallery item answer the item route gives for a vector's record. */
function itemOf(input: RowsInput): GalleryItem {
  const resolved: Record<string, unknown> = { prompt: input.prompt }
  if (input.negative_prompt !== null) resolved.negative_prompt = input.negative_prompt
  if (input.seed !== null) resolved.seed = input.seed
  if (input.steps !== null) resolved.steps = input.steps
  const originLabel: GalleryItem['origin_label'] =
    input.origin === 'api'
      ? { origin_key: 'mggl.origin.api', origin_params: {} }
      : input.origin === 'forwarded'
        ? { origin_key: 'mggl.origin.forwarded', origin_params: { device: input.device ?? '' } }
        : null
  return {
    id: 'vr',
    origin: input.origin === 'chat' ? { kind: 'chat', conversation: 'B', message: 'B-m2' } : { kind: input.origin },
    job_id: 'job-vr',
    mode: input.mode,
    resolved,
    prompt: input.prompt,
    workflow: input.workflow,
    media_type: input.type === 'video' ? 'video/mp4' : 'image/png',
    bytes: input.bytes,
    width: input.width,
    height: input.height,
    duration_s: input.duration_s,
    created_at: Date.parse(input.created),
    sha256: null,
    chat: input.chat_title === null ? null : { id: 'B', title: input.chat_title, message_id: 'B-m2', branch_path: [] },
    referencing_chats: { count: input.chat_title === null ? 0 : 1, ...(input.chat_title === null ? {} : { title: input.chat_title }) },
    origin_label: originLabel,
  }
}

describe('mggl_viewer_rows', () => {
  for (const entry of vectors.cases) {
    it(galleryVectorName(vectors, entry), () => {
      const expected = Object.entries(entry.expect.rows).map(([labelKey, value]) => ({
        labelKey,
        value: labelKey === 'mggl.viewer.created' ? Date.parse(String(value)) : value,
      }))
      expect(viewerRows(itemOf(entry.input))).toEqual(expected)
    })
  }
})
