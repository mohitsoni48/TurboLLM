// Builds the worker log of checks.md (Harness: worker log) for one media host from what a flow captured: the items with
// their created times and when they were stored, the fake classifier's record (each item has its own red value, so a
// frame names its item), the daemon's verdict lines, the deletes and the intervals in which the test wanted judging.
import type { LogCapture } from '../../../test/test-support/jobs-capture'
import type { FakeClassifier } from './fake-classifier'
import { verdictLines, type WorkerLog } from './nsfw-judges'

export interface LoggedItem {
  id: string
  createdAt: number
  /** When it was stored or registered (0 when it was there before the capture). */
  availableMs: number
  /** The red value of its frames. */
  red: number
}

export interface WorkerCapture {
  items: LoggedItem[]
  classifier: FakeClassifier
  log: LogCapture
  deleted?: Record<string, number>
  wanted: [number, number | null][]
  endMs: number
}

export function workerLogOf(capture: WorkerCapture): WorkerLog {
  const ids = new Set(capture.items.map((item) => item.id))
  const writes = verdictLines(capture.log.entries)
    .filter((line) => ids.has(line.mediaId))
    .map((line) => ({ id: line.mediaId, at_ms: line.at, verdict: line.verdict }))
  // Runs in the order the classifier was given their first frame: runs starting in the same millisecond keep their
  // real order through the judge's stable sort by start time.
  const firstFrameAt = (item: LoggedItem) => capture.classifier.frames.findIndex((frame) => frame.red === item.red)
  const runs = [...capture.items]
    .sort((a, b) => firstFrameAt(a) - firstFrameAt(b))
    .flatMap((item) => {
      const frames = capture.classifier.framesOfRed(item.red)
      if (frames.length === 0) return []
      const written = writes.find((write) => write.id === item.id)
      const lastEnd = Math.max(...frames.map((frame) => frame.end ?? capture.endMs))
      return [{ id: item.id, start_ms: Math.min(...frames.map((frame) => frame.start)), end_ms: written ? Math.max(written.at_ms, lastEnd) : lastEnd }]
    })
  return {
    items: capture.items.map((item) => ({ id: item.id, created_at: item.createdAt, available_ms: item.availableMs })),
    deleted: capture.deleted ?? {},
    wanted: capture.wanted,
    runs,
    writes,
    end_ms: capture.endMs,
  }
}
