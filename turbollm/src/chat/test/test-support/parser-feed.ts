// Feeds a model output to a reply parser read by read, the way generation-core.ts drives it (feedChunk per streamed
// chunk, releaseHeld when a tool call begins, flushState at the end of the stream), and records what each read
// released in the shape of vector chef_reply_hold: `[kind, text]` pairs, `content` for a delta.

export type Release = [kind: 'reasoning' | 'content', text: string]

/** One read of the vector: a chunk, or a tool call beginning (`release_held`). */
export type FeedStep = string | { release_held: true }

interface ParseEventLike {
  type: string
  text: string
}

/** The parser module's entry points, for the current parser and the base copy alike. */
export interface ReplyParser<S> {
  initParseState(tags?: unknown): S
  feedChunk(state: S, raw: string): { state: S; events: ParseEventLike[] }
  flushState(state: S): ParseEventLike[]
  releaseHeld(state: S): { state: S; events: ParseEventLike[] }
}

export interface FeedResult {
  reads: Release[][]
  end: Release[]
  reasoning: string
  content: string
}

/** Splits `text` whole, or into chunks of `size` characters (by code point). */
export function splitText(text: string, split: 'whole' | number): string[] {
  if (split === 'whole') return [text]
  const characters = [...text]
  const chunks: string[] = []
  for (let i = 0; i < characters.length; i += split) chunks.push(characters.slice(i, i + split).join(''))
  return chunks
}

export function feedParser<S>(parser: ReplyParser<S>, steps: readonly FeedStep[], tags?: unknown): FeedResult {
  let state = tags === undefined ? parser.initParseState() : parser.initParseState(tags)
  const reads: Release[][] = []
  for (const step of steps) {
    const answer = typeof step === 'string' ? parser.feedChunk(state, step) : parser.releaseHeld(state)
    state = answer.state
    reads.push(releasesOf(answer.events))
  }
  const end = releasesOf(parser.flushState(state))
  const all = [...reads.flat(), ...end]
  return {
    reads,
    end,
    reasoning: all.filter(([kind]) => kind === 'reasoning').map(([, text]) => text).join(''),
    content: all.filter(([kind]) => kind === 'content').map(([, text]) => text).join(''),
  }
}

/** A read's events as releases: empty texts dropped, neighbours of one kind joined (one release per run of a kind). */
function releasesOf(events: readonly ParseEventLike[]): Release[] {
  const releases: Release[] = []
  for (const event of events) {
    if (!event.text) continue
    const kind = event.type === 'reasoning' ? 'reasoning' : 'content'
    const last = releases.at(-1)
    if (last && last[0] === kind) last[1] += event.text
    else releases.push([kind, event.text])
  }
  return releases
}
