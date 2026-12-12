// What the assistant says while a tool runs in a voice conversation, so the silence does not sound like a hang
// (ADR-500 decision 8, arch 2.7). One short phrase on a reply's first tool call, never two for one reply, and never
// the same phrase twice in a row.
//
// PURE: no timers, no speech; `random` is injected so a test can fix the order.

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
