// What the assistant says while a tool runs in a voice conversation, so the silence does not sound like a hang
// (ADR-500 decision 8, arch 2.7). One short phrase on a reply's first tool call, never two for one reply, and never
// the same phrase twice in a row.
//
// PURE: no timers, no speech; `random` is injected so a test can fix the order.
import type { LiveToolCall } from '../chat-types'

export const ENGLISH_FILLERS = [
  'Let me check that.',
  'One moment while I look that up.',
  'Give me a second to check.',
  'Let me take a look.',
  'Just a moment, I\'m checking that now.',
  'Bear with me while I look into it.',
] as const

/** The phrases in shuffled rounds: each said once per round, and a round never opens on the phrase the last one
 *  ended on. */
/** The language the fillers are written in: they are said only into a conversation read in it, or not known yet. */
export const FILLER_LANGUAGE = 'en'

/** Where the conversation is when a tool call arrives, for whether it gets a filler. */
export interface FillerLoop {
  chatKey: string | null
  /** The reply the loop follows (streaming in its chat). */
  followedReply: string | null
  cascade: boolean
  /** The browser speaker reads the reply (not a spoken reply's own voice). */
  browserSpeaksReply: boolean
  /** What the browser speaker is reading now, if anything. */
  reading: string | null
  /** The language the conversation is read in, null while not known. */
  language: string | null
}

/** PURE: whether a tool call asks for a filler. It must be running without anyone being asked: the daemon's run-time
 *  pending frame (running: true), never the announce (it comes before the policy is known), and never a call that asked
 *  ("let me check" while the user is asked to click would mislead; none after Allow either, founder ruling X-1). It
 *  must be in the reply this loop follows, of a turn read aloud by the browser speaker (a spoken reply has its own
 *  voice), with no other message being read, in a conversation read in English or not known yet (the fillers are
 *  English). Once per reply is the machine's gate. */
export function toolCallAsksForFiller(
  call: Pick<LiveToolCall, 'status' | 'running'>,
  where: { convId: string; replyId: string },
  loop: FillerLoop,
): boolean {
  // The filler is said by the browser speaker (speaker.interject): only a reply that speaker reads may get one. The
  // cascade flag alone does not say so (nothing marks a turn non-cascade yet, review P5 B-2).
  if (call.status !== 'pending' || call.running !== true || !loop.cascade || !loop.browserSpeaksReply) return false
  if (where.convId !== loop.chatKey || where.replyId !== loop.followedReply) return false
  // A reading of another message (a Speak button) is the user's: the loop adds nothing to it (arch §2.6).
  if (loop.reading !== null && loop.reading !== loop.followedReply) return false
  return loop.language === null || loop.language === FILLER_LANGUAGE
}

export class RotatingFillers {
  private round: string[] = []
  private last: string | undefined

  constructor(private readonly phrases: readonly string[], private readonly random: () => number = Math.random) {}

  next(): string {
    if (this.round.length === 0) this.round = this.newRound()
    this.last = this.round.shift()!
    return this.last
  }

  private newRound(): string[] {
    const round = shuffled(this.phrases, this.random)
    if (round.length > 1 && round[0] === this.last) [round[0], round[1]] = [round[1], round[0]]
    return round
  }
}

/** One filler per reply: a reattached stream replays its tool-call frames, and a second tool call of the same reply
 *  must not speak again. */
export class FillerGate {
  private readonly spoken = new Set<string>()

  shouldSpeak(replyId: string): boolean {
    if (this.spoken.has(replyId)) return false
    this.spoken.add(replyId)
    return true
  }
}

/** A Fisher-Yates shuffle of a copy of `items`. */
function shuffled(items: readonly string[], random: () => number): string[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}
