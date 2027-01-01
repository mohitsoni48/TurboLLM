// SB-20 (plan section 8, fixed under tests by owner decision): a chat must not read a generated video into page
// memory when it shows it. Today GenerationResult points the video element at a Blob of `/api/v1/media/:id/file`, so
// a 2 GiB video costs 2 GiB of page memory before play. The fix gives the chat video the gallery's view address
// (SF-4): the element streams from `/api/v1/media-transfer/<token>` and the page never fetches the file. Images keep
// their current loading. Runs the real app at a chat with a done video over the gallery daemon.
import { waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeGalleryApp, openGalleryApp } from '../../test/mggl-app'
import { chatWithMedia, T0 } from '../../test/mggl-scenes'

vi.setConfig({ testTimeout: 40_000 })

afterEach(() => {
  closeGalleryApp()
  vi.restoreAllMocks()
})

describe('a generated video in a chat', () => {
  it('SB-20 streams from a view address and the page never fetches the video file into memory', async () => {
    const { tab, daemon } = await openGalleryApp('/workspace/chat/A', {}, (d) => {
      chatWithMedia(d, 'A', 'Fox studies', T0, [{ id: 'A-m1', role: 'user' }, { id: 'A-m2', media: { id: 'v1', type: 'video', prompt: 'a running otter' } }])
      d.seed({ id: 'v1', type: 'video', mode: 'text_to_video', durationS: 4, createdAt: T0 + 1000, refs: [{ chatId: 'A', messageId: 'A-m2' }] })
    })
    const video = await waitFor(
      () => {
        const found = tab.root.querySelector<HTMLVideoElement>('[data-testid="mgch.result.video"]')
        if (!found) throw new Error('no mgch.result.video')
        return found
      },
      { timeout: 15_000 },
    )
    await waitFor(() => expect(video.getAttribute('src') ?? '').toMatch(/\/api\/v1\/media-transfer\/[^/]+$/))
    expect(video.getAttribute('src') ?? '').not.toMatch(/^blob:/)
    const addresses = daemon.galleryRequestsTo('POST', /^\/api\/v1\/media\/v1\/address$/)
    expect(addresses.map((r) => (r.body as { purpose?: string } | undefined)?.purpose)).toEqual(['view'])
    expect(daemon.galleryRequestsTo('GET', /^\/api\/v1\/media\/v1\/file$/)).toHaveLength(0)
    expect(daemon.requests.filter((r) => r.method === 'GET' && /\/api\/v1\/media\/v1\/file$/.test(r.path))).toHaveLength(0)
  })
})
