// vector:mgap_video_status through the planned pure seam `media/api/domain/video-view.ts` videoStatus (plan section 2).
// The caller keeps the last progress sent per video ID and hands it back on the next read, as Videos.retrieve does.
import assert from 'node:assert/strict'
import test from 'node:test'
import { seamFunction } from '../../test/test-support/seam'
import { filled, loadApiVectors, vectorTestName } from './test-support/jobs-api'

interface StatusRead {
  state: string
  percent: number | null
  failure?: { category: string; reason: string }
}

interface VideoView {
  status: string
  progress: number
  error: { code: string; message: string } | null
  has_completed_at: boolean
}

type VideoStatus = (read: StatusRead, previousProgress: number) => VideoView

const vectors = loadApiVectors<{ reads: StatusRead[] }, { reads: VideoView[] }>('mgap_video_status')

/** The vector names a message by its string key (`mgen.state.interrupted`); the answer carries its English text. */
function expectedView(view: VideoView): VideoView {
  if (!view.error) return view
  const message = /^mg[a-z]+\.[a-z_.]+$/.test(view.error.message) ? filled(view.error.message) : view.error.message
  return { ...view, error: { ...view.error, message } }
}

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry, 'MGAP-C-105'), async () => {
    const videoStatus = await seamFunction<VideoStatus>('media/api/domain/video-view.ts', 'videoStatus', 'MGAP-C-105')
    let previous = 0
    entry.input.reads.forEach((read, index) => {
      const view = videoStatus(read, previous)
      assert.deepEqual(view, expectedView(entry.expect.reads[index]), `read ${index + 1} (${read.state}, percent ${read.percent})`)
      previous = view.progress
    })
  })
}
