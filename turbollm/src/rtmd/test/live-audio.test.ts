// flow:rtmd-live-audio-frames (RTMD-C-005.7): a spoken reply with live audio sends `audio_chunk` frames with no id, each
// between two numbered frames, in the order and count recorded on the base commit (corpus/live-audio.json, written
// under RTMD_RECORD=1), and the frame list passes the replay judge. Behaviour the refactor keeps: passes on the base.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { pcm16ToWav } from '../../engines/audio-reply/wav'
import { startFakeRealtimeEngine } from '../../test-support/fake-realtime-engine'
import { writeFileAtomicSync } from '../../util/atomic-write'
import { CORPUS_DIR, corpusBase, withoutMeasurements } from './test-support/corpus'
import { Fixtures } from './test-support/fixtures'
import { type Answer, type Frame, replayJudge } from './test-support/judges'
import { HOST, RtmdDaemon } from './test-support/rtmd-daemon'
import { SseReader } from './test-support/sse'

const RECORDING = join(CORPUS_DIR, 'live-audio.json')
/** Stats keys a reply carries only when its timing made them non-zero (genMs and tps of a 0 ms generation). */
const TIMING_KEYS = ['genMs', 'tps', 'ttftMs', 'thinkMs']

function withoutTimingKeys(answer: Answer): Answer {
  const frames = (answer.frames ?? []).map((frame) => {
    if (!('event' in frame)) return frame
    const data = frame.data as { message?: { stats?: Record<string, unknown> } }
    const stats = data?.message?.stats
    if (!stats) return frame
    const kept = Object.fromEntries(Object.entries(stats).filter(([key]) => !TIMING_KEYS.includes(key)))
    return { ...frame, data: { ...data, message: { ...data.message, stats: kept } } }
  })
  return { ...answer, frames }
}

const CLIP = `data:audio/wav;base64,${pcm16ToWav(Buffer.alloc(4800 * 2, 3), 16000).toString('base64')}`

test('RTMD-C-005.7 flow:rtmd-live-audio-frames: audio_chunk frames carry no id, each sits between numbered frames, and the frames are as recorded', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  const engine = await startFakeRealtimeEngine()
  t.after(() => engine.stop())
  rtmd.model.speaks = true
  rtmd.model.url = engine.baseUrl
  const res = await rtmd.call(HOST, `/api/v1/conversations/${await fx.conversation()}/messages`, { method: 'POST', body: { audio: [CLIP], replyAudio: true, streamAudio: true } })
  assert.equal(res.status, 200)
  const frames = await new SseReader(res).rest()
  const answer: Answer = withoutMeasurements({ status: 200, headers: { 'content-type': res.headers.get('content-type') ?? '' }, frames })
  if (process.env.RTMD_RECORD === '1') writeFileAtomicSync(RECORDING, `${JSON.stringify({ baseCommit: corpusBase().baseCommit, answer }, null, 1)}\n`)
  const recorded = JSON.parse(readFileSync(RECORDING, 'utf8')) as { baseCommit: string; answer: Answer }
  assert.equal(recorded.baseCommit, corpusBase().baseCommit)

  const chunks = frames.flatMap((frame, index) => ('event' in frame && frame.event === 'audio_chunk' ? [index] : []))
  assert.ok(chunks.length > 0, 'no audio_chunk frame')
  const numbered = (frame: Frame | undefined) => frame !== undefined && 'id' in frame && frame.id !== null
  for (const index of chunks) {
    assert.equal((frames[index] as { id: string | null }).id, null, `audio_chunk ${index} has an id`)
    const before = frames.slice(0, index).reverse().find((f) => !('event' in f && f.event === 'audio_chunk'))
    const after = frames.slice(index + 1).find((f) => !('event' in f && f.event === 'audio_chunk'))
    assert.ok(numbered(before) && numbered(after), `audio_chunk ${index} is not between two numbered frames`)
  }
  const recordedEvents = (recorded.answer.frames ?? []).map((f) => ('event' in f ? f.event : ':'))
  assert.deepEqual(frames.map((f) => ('event' in f ? f.event : ':')), recordedEvents, 'the frame order and count')
  const verdict = replayJudge({ recorded: withoutTimingKeys(recorded.answer), replayed: withoutTimingKeys(answer), changedBy: [] })
  assert.equal(verdict.reason, 'equal', verdict.differences.join('; '))
})
