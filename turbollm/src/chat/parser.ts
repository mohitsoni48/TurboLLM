// Pure streaming parse state machine extracted from chat-routes.ts.
// No I/O — callers drive the loop and dispatch the returned events.
import { closeReplyOpening, readReplyOpening, UNREAD_OPENING, type ReplyOpening } from './interruption-marks'

export const THINK_OPEN = '<think>'
export const THINK_CLOSE = '</think>'
export const CHAN_ANALYSIS_OPEN = '<|channel|>analysis<|message|>'
export const CHAN_CLOSE = '<|end|>'
export const CHAN_FINAL_SKIP = '<|start|>assistant<|channel|>final<|message|>'

export type ParsePhase = 'initial' | 'reasoning' | 'skipFinal' | 'content'

/** A reasoning block's tags: its opener, its closer, and for a channel reply the marker that follows the closer. */
export interface ReasoningTag {
  open: string
  close: string
  final?: string
}

/** The tags the parser looks for in a reply, in order of preference when two openers start at one place. */
export const REPLY_TAGS: readonly ReasoningTag[] = [
  { open: THINK_OPEN, close: THINK_CLOSE },
  { open: CHAN_ANALYSIS_OPEN, close: CHAN_CLOSE, final: CHAN_FINAL_SKIP },
]

export interface ParseState {
  phase: ParsePhase
  /** Whether the reasoning block read is a channel one (its tag has a final marker). */
  isChannel: boolean
  buf: string
  /** The reply's opening, held while it could be a copied interruption note (interruption-marks.ts). */
  opening: ReplyOpening
  /** The tags looked for (REPLY_TAGS unless a caller gave its own). */
  tags: readonly ReasoningTag[]
  /** Characters received while the opening window was open (phase `initial`). */
  windowRead: number
  /** The tag of the reasoning block being read, or whose closer was the last read. */
  reasoningTag: ReasoningTag | null
  /** Whether text other than whitespace has been read since the channel closer (phase `skipFinal`). */
  readAfterCloser: boolean
}

export interface ParseEvent {
  type: 'reasoning' | 'delta'
  text: string
}

export function initParseState(tags: readonly ReasoningTag[] = REPLY_TAGS): ParseState {
  return { phase: 'initial', isChannel: false, buf: '', opening: UNREAD_OPENING, tags, windowRead: 0, reasoningTag: null, readAfterCloser: false }
}

/** Feed one raw-content chunk into the streaming parser. Returns the updated state
 *  and zero or more events (reasoning or content deltas) ready for dispatch. */
export function feedChunk(state: ParseState, raw: string): { state: ParseState; events: ParseEvent[] } {
  const { state: next, events } = splitChunk(state, raw)
  return withoutCopiedNotes(next, events)
}

/** One step of the phase machine: what it released, and what is left to read. */
interface Step {
  state: ParseState
  events: ParseEvent[]
  /** Nothing more can be decided until the next chunk. */
  waits: boolean
}

function splitChunk(state: ParseState, raw: string): { state: ParseState; events: ParseEvent[] } {
  const events: ParseEvent[] = []
  let current: ParseState = { ...state, buf: state.buf + raw, windowRead: state.phase === 'initial' ? state.windowRead + raw.length : state.windowRead }
  while (current.buf.length > 0) {
    const step = stepPhase(current)
    events.push(...step.events)
    current = step.state
    if (step.waits) break
  }
  return { state: current, events }
}

function stepPhase(state: ParseState): Step {
  if (state.phase === 'initial') return readOpening(state)
  if (state.phase === 'reasoning') return readReasoning(state)
  if (state.phase === 'skipFinal') return skipFinalMarker(state)
  return { state: { ...state, buf: '' }, events: [{ type: 'delta', text: state.buf }], waits: true }
}

/** The opening window: an opener anywhere in the unread text starts reasoning; without one, the window closes once
 *  more characters than the longest opener's length minus one were received, and otherwise everything but an end
 *  that could start an opener is released. */
function readOpening(state: ParseState): Step {
  const { buf, tags } = state
  const found = earliestOpener(buf, tags)
  if (found) {
    const before: ParseEvent[] = found.at > 0 ? [{ type: 'delta', text: buf.slice(0, found.at) }] : []
    const reasoning = { ...state, phase: 'reasoning' as const, reasoningTag: found.tag, isChannel: found.tag.final !== undefined, buf: buf.slice(found.at + found.tag.open.length) }
    return { state: reasoning, events: before, waits: false }
  }
  const longestOpener = Math.max(...tags.map((tag) => tag.open.length))
  if (state.windowRead > longestOpener - 1) return { state: { ...state, phase: 'content', buf: '' }, events: [{ type: 'delta', text: buf }], waits: true }
  return release(state, 'delta', heldTailLength(buf, tags.map((tag) => tag.open)))
}

/** A reasoning block: its closer ends it; otherwise everything but an end that could start the closer is released. */
function readReasoning(state: ParseState): Step {
  const tag = state.reasoningTag
  if (!tag) return { state: { ...state, phase: 'content' }, events: [], waits: false }
  const closeAt = state.buf.indexOf(tag.close)
  if (closeAt < 0) return release(state, 'reasoning', heldTailLength(state.buf, [tag.close]))
  const events: ParseEvent[] = closeAt > 0 ? [{ type: 'reasoning', text: state.buf.slice(0, closeAt) }] : []
  const phase = tag.final === undefined ? 'content' : 'skipFinal'
  return { state: { ...state, phase, buf: state.buf.slice(closeAt + tag.close.length) }, events, waits: false }
}

/** After a channel closer (CHEF-C-032): whitespace directly after the closer is dropped, the first whole final marker
 *  is removed wherever it comes, and every other character is content; only an end that could start the marker is
 *  held. A later marker is content. */
function skipFinalMarker(state: ParseState): Step {
  const marker = state.reasoningTag?.final ?? ''
  const buf = state.readAfterCloser ? state.buf : state.buf.trimStart()
  const markerAt = buf.indexOf(marker)
  if (markerAt >= 0) {
    const before: ParseEvent[] = markerAt > 0 ? [{ type: 'delta', text: buf.slice(0, markerAt) }] : []
    return { state: { ...state, phase: 'content', buf: buf.slice(markerAt + marker.length) }, events: before, waits: false }
  }
  const step = release({ ...state, buf }, 'delta', heldTailLength(buf, [marker]))
  return { ...step, state: { ...step.state, readAfterCloser: state.readAfterCloser || step.events.length > 0 } }
}

/** Releases all of the unread text as `type` but its last `held` characters, and waits for the next chunk. */
function release(state: ParseState, type: ParseEvent['type'], held: number): Step {
  const cut = state.buf.length - held
  const events: ParseEvent[] = cut > 0 ? [{ type, text: state.buf.slice(0, cut) }] : []
  return { state: { ...state, buf: state.buf.slice(cut) }, events, waits: true }
}

/** The earliest opener in `text`; at one place, the first in the tag list. */
function earliestOpener(text: string, tags: readonly ReasoningTag[]): { at: number; tag: ReasoningTag } | null {
  let earliest: { at: number; tag: ReasoningTag } | null = null
  for (const tag of tags) {
    const at = text.indexOf(tag.open)
    if (at >= 0 && (earliest === null || at < earliest.at)) earliest = { at, tag }
  }
  return earliest
}

/** The length of the longest end of `text` that is a proper prefix of one of `tags`: what must be held until the
 *  next chunk decides whether it is that tag. */
export function heldTailLength(text: string, tags: readonly string[]): number {
  let longest = 0
  for (const tag of tags) {
    for (let length = Math.min(tag.length - 1, text.length); length > longest; length--) {
      if (text.endsWith(tag.slice(0, length))) {
        longest = length
        break
      }
    }
  }
  return longest
}

/** Passes the reply's text through its opening, so a copied interruption note never becomes reply text. */
function withoutCopiedNotes(state: ParseState, events: ParseEvent[]): { state: ParseState; events: ParseEvent[] } {
  let opening = state.opening
  const shownEvents: ParseEvent[] = []
  for (const ev of events) {
    if (ev.type === 'reasoning') {
      shownEvents.push(ev)
      continue
    }
    const read = readReplyOpening(opening, ev.text)
    opening = read.opening
    if (read.shown) shownEvents.push({ type: 'delta', text: read.shown })
  }
  return { state: { ...state, opening }, events: shownEvents }
}

/** Flush any remaining buffer at end-of-stream, with what the reply's opening still held. */
export function flushState(state: ParseState): ParseEvent[] {
  const rest: ParseEvent[] = !state.buf ? [] : [{ type: state.phase === 'reasoning' ? 'reasoning' : 'delta', text: state.buf }]
  const { state: read, events } = withoutCopiedNotes(state, rest)
  const held = closeReplyOpening(read.opening)
  return held ? [...events, { type: 'delta', text: held }] : events
}

/** Release everything held mid-stream, where the round's text has ended for now (a tool call begins): the events
 *  flushState gives, and a state that holds nothing, so nothing is released twice. Text after it streams as content. */
export function releaseHeld(state: ParseState): { state: ParseState; events: ParseEvent[] } {
  const phase = state.phase === 'initial' ? 'content' : state.phase
  return { state: { ...state, phase, buf: '', opening: { ...UNREAD_OPENING, settled: true } }, events: flushState(state) }
}
