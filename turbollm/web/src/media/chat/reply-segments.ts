// A stored reply that holds generate calls that never ran, in the order it was written (MGCH-C-091.5): the text before
// each such call, the call, and the text after the last one. The reply's timeline places each call after the text
// written before it; the text after the last block is in the reply's content only.
import type { MessageTimelineBlock, ToolCallRecord } from '../../lib/chat-types'

/** A text segment's `at` is where its text starts in the reply, which also keys it. */
export type ReplySegment = { kind: 'text'; text: string; at: number } | { kind: 'not_run'; call: ToolCallRecord & { notRun: NonNullable<ToolCallRecord['notRun']> } }

/** The calls of `calls` that never ran and that the timeline places, by ID. */
export function placedNotRunCalls(timeline: readonly MessageTimelineBlock[] | undefined, calls: readonly ToolCallRecord[]): Set<string> {
  const notRun = new Set(calls.filter((call) => call.notRun).map((call) => call.id))
  return new Set((timeline ?? []).flatMap((block) => (block.type === 'tool' && notRun.has(block.id) ? [block.id] : [])))
}

export function replySegments(content: string, timeline: readonly MessageTimelineBlock[], calls: readonly ToolCallRecord[]): ReplySegment[] {
  const byId = new Map(calls.map((call) => [call.id, call]))
  const segments: ReplySegment[] = []
  let placed = 0
  for (const block of timeline) {
    if (block.type === 'text') {
      appendText(segments, block.text, placed)
      placed += block.text.length
      continue
    }
    const call = block.type === 'tool' ? byId.get(block.id) : undefined
    if (call?.notRun) segments.push({ kind: 'not_run', call: { ...call, notRun: call.notRun } })
  }
  if (content.length > placed) appendText(segments, content.slice(placed), placed)
  return segments
}

function appendText(segments: ReplySegment[], text: string, at: number): void {
  if (!text) return
  const last = segments.at(-1)
  if (last?.kind === 'text') last.text += text
  else segments.push({ kind: 'text', text, at })
}
