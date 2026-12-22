// The generation frames of a followed reply (plan section 5) folded into its live view: each part at its place in the
// timeline, its end, the parts replayed on an attach, and the reply waiting for the chat model (MGCH-C-003,
// MGCH-C-050, MGCH-C-056). A `delta` ends the wait: the reply has started.
import type { GenerationMediaItem, GenerationMode, PartAddedFrame, PartDoneFrame, WaitingFrame } from '../media/chat/generation-types'
import type { ChatFrame, LiveToolCall } from './chat-types'
import type { LiveBlock, LiveGeneration } from './live-timeline'

/** The reply's wait, with when the page heard of it (the newer of it and the parent's model wait state is shown). */
export type LiveWait = WaitingFrame & { at: number }

export interface GenerationLive {
  timeline: LiveBlock[]
  waiting: LiveWait | null
}

type GenerationFrame = Extract<ChatFrame, { event: 'part_added' | 'part_done' | 'parts' | 'job_progress' | 'waiting' }>

const GENERATION_EVENTS = new Set(['part_added', 'part_done', 'parts', 'job_progress', 'waiting'])

export function isGenerationFrame(frame: ChatFrame): frame is GenerationFrame {
  return GENERATION_EVENTS.has(frame.event)
}

/** The mode and prompt of the generate call a tool part belongs to: the latest generate call before it. */
function requestedOf(timeline: LiveBlock[]): { mode?: GenerationMode; prompt?: string } {
  const call = timeline.findLast((block): block is { kind: 'tool'; call: LiveToolCall } => block.kind === 'tool' && block.call.name.startsWith('generate_'))?.call
  if (!call) return {}
  const video = call.name === 'generate_video'
  const edits = typeof call.args.input_image === 'string'
  const mode: GenerationMode = video ? (edits ? 'image_to_video' : 'text_to_video') : edits ? 'image_to_image' : 'text_to_image'
  return { mode, prompt: typeof call.args.prompt === 'string' ? call.args.prompt : undefined }
}

function withPart(timeline: LiveBlock[], frame: PartAddedFrame): LiveBlock[] {
  const at = timeline.findIndex((block) => block.kind === 'generation' && block.part.partId === frame.partId)
  if (at >= 0) {
    const block = timeline[at] as { kind: 'generation'; part: LiveGeneration }
    const updated = timeline.slice()
    updated[at] = { kind: 'generation', part: { ...block.part, jobId: frame.jobId, state: frame.state, refusal: frame.refusal ?? null } }
    return updated
  }
  const part: LiveGeneration = { partId: frame.partId, jobId: frame.jobId, origin: frame.origin, state: frame.state, refusal: frame.refusal ?? null, mediaItems: [], ...requestedOf(timeline) }
  return [...timeline, { kind: 'generation', part }]
}

function withPartDone(timeline: LiveBlock[], frame: PartDoneFrame): LiveBlock[] {
  return timeline.map((block) => {
    if (block.kind !== 'generation' || block.part.partId !== frame.partId) return block
    const mediaItems: GenerationMediaItem[] = frame.mediaItems ?? block.part.mediaItems
    const refusal = frame.category ? { category: frame.category, reason: frame.reason ?? '' } : block.part.refusal
    return { kind: 'generation', part: { ...block.part, jobId: frame.jobId ?? block.part.jobId, state: frame.state, mediaItems, refusal } }
  })
}

/** The live view once `frame` is applied. */
export function withGenerationFrame(live: GenerationLive, frame: GenerationFrame): GenerationLive {
  switch (frame.event) {
    case 'part_added':
      return { ...live, timeline: withPart(live.timeline, frame.data) }
    case 'part_done':
      return { ...live, timeline: withPartDone(live.timeline, frame.data) }
    case 'parts': {
      const parts = Array.isArray(frame.data) ? frame.data : frame.data.parts
      return { ...live, timeline: parts.reduce(withPart, live.timeline) }
    }
    case 'waiting':
      return { ...live, waiting: { ...frame.data, at: Date.now() } }
    case 'job_progress':
      return live
  }
}
