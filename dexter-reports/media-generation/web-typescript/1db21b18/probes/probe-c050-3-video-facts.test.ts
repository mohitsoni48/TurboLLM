// QA probe (not a project test): MGEN-C-050.3 video width, height and duration read by the store's own readers, on a
// WebM (VP9, 32x24, 3 s) and an MP4 with its moov after mdat (40x20, 1.5 s), both made by ffmpeg for this probe.
import assert from 'node:assert/strict'
import { open } from 'node:fs/promises'
import { test } from 'node:test'
import { videoFacts } from '../../../../../turbollm/src/media/store/video-facts'

async function factsOf(path: string, type: string) {
  const fh = await open(path, 'r')
  try {
    return await videoFacts(type, async (at: number, length: number) => {
      const buf = Buffer.alloc(length); const { bytesRead } = await fh.read(buf, 0, length, at); return new Uint8Array(buf.subarray(0, bytesRead))
    })
  } finally { await fh.close() }
}
test('probe: webm and mp4 facts', async () => {
  const dir = process.env.QA_VID_DIR as string
  const webm = await factsOf(`${dir}/q.webm`, 'video/webm')
  const mp4 = await factsOf(`${dir}/q.mp4`, 'video/mp4')
  console.log('PROBE webm', JSON.stringify(webm), 'mp4', JSON.stringify(mp4))
  assert.deepEqual({ w: webm?.width, h: webm?.height }, { w: 32, h: 24 }); assert.ok(Math.abs((webm?.durationS ?? 0) - 3) < 0.1)
  assert.deepEqual({ w: mp4?.width, h: mp4?.height }, { w: 40, h: 20 }); assert.ok(Math.abs((mp4?.durationS ?? 0) - 1.5) < 0.1)
})
