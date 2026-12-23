// flow:tsup-one-media-store (TSUP-C-041.1, TSUP-C-041.2): the gallery's fake item store is the only store that answers
// a media read by ID, and a chat seeded with media (chatWithMedia, chatWithResults) carries on each media part the job
// ID of the item's record. Reads go over the fake daemon, as the page's would.
import { afterEach, describe, expect, it } from 'vitest'
import type { GenerationPartWire, MessageWire } from './mgch-chat-daemon'
import { type GalleryDaemon, installGalleryDaemon } from './mggl-gallery-daemon'
import { chatWithMedia, T0 } from './mggl-scenes'
import { chatWithResults } from './mgnb-scene'

let daemon: GalleryDaemon | undefined

afterEach(() => {
  daemon?.uninstall()
  daemon = undefined
})

describe('one fake media store', () => {
  it('TSUP-C-041.1 a media read by ID is answered from the gallery store, shows a change to its record, and the chat daemon keeps no second store', async () => {
    daemon = installGalleryDaemon()
    daemon.seed({ id: 'm-1', jobId: 'job-m-1' })
    daemon.seed({ id: 'm-2', jobId: 'job-m-2' })
    chatWithMedia(daemon, 'A', 'Chat A', T0, [{ id: 'u1' }, { id: 'a1', media: { id: 'm-new' } }])

    expect(await mediaRecord('m-1')).toMatchObject({ id: 'm-1', job_id: 'job-m-1', nsfw_verdict: 'pending' })
    expect(await mediaRecord('m-2')).toMatchObject({ id: 'm-2', job_id: 'job-m-2' })
    expect(await mediaRecord('m-new')).toMatchObject({ id: 'm-new' })

    await daemon.judge('m-1', 'flagged')
    expect(await mediaRecord('m-1')).toMatchObject({ id: 'm-1', nsfw_verdict: 'flagged' })
    expect(daemon).not.toHaveProperty('media_items')
  })

  it('TSUP-C-041.2 every media part of a chat seeded by chatWithMedia or chatWithResults carries the job ID of its item record', async () => {
    daemon = installGalleryDaemon()
    daemon.seed({ id: 'm-seeded', jobId: 'job-of-the-record' })
    chatWithMedia(daemon, 'A', 'Chat A', T0, [
      { id: 'u1' },
      { id: 'a1', media: { id: 'm-seeded' } },
      { id: 'u2' },
      { id: 'a2', media: { id: 'm-new', type: 'video' } },
    ])
    chatWithResults(daemon, 'B', [{ id: 'r-1', fields: { jobId: 'job-r-1-record' } }, { id: 'r-2' }])

    const parts = [...(await mediaParts('A')), ...(await mediaParts('B'))]
    expect(parts.map((part) => part.mediaId)).toEqual(['m-seeded', 'm-new', 'r-1', 'r-2'])
    for (const part of parts) {
      const record = await mediaRecord(part.mediaId)
      expect({ media: part.mediaId, job: part.jobId }).toEqual({ media: part.mediaId, job: record.job_id })
    }
    expect(parts.find((part) => part.mediaId === 'm-seeded')?.jobId).toBe('job-of-the-record')
    expect(parts.find((part) => part.mediaId === 'r-1')?.jobId).toBe('job-r-1-record')
  })
})

async function mediaRecord(id: string): Promise<Record<string, unknown>> {
  const answer = await fetch(`/api/v1/media/${encodeURIComponent(id)}`)
  expect(answer.status, `GET /api/v1/media/${id}`).toBe(200)
  return (await answer.json()) as Record<string, unknown>
}

/** Each media item of each generation part of chat `chatId`, with the job ID its part names. */
async function mediaParts(chatId: string): Promise<{ mediaId: string; jobId: string | null }[]> {
  const answer = await fetch(`/api/v1/conversations/${encodeURIComponent(chatId)}`)
  expect(answer.status).toBe(200)
  const { messages } = (await answer.json()) as { messages: MessageWire[] }
  return messages
    .flatMap((message) => message.generationParts ?? [])
    .flatMap((part: GenerationPartWire) => part.mediaItems.map((item) => ({ mediaId: item.id, jobId: part.jobId })))
}
