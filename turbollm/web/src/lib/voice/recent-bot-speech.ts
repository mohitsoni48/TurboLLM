// The words the reading said lately, so a cut-in that only repeats them can be recognised as the reply's own echo
// (ADR-500 decision 5, arch 2.4). Fed every spoken word, fillers included: the mic hears those too.
//
// PURE apart from the injected clock.
import { normalised } from './cut-in'

interface SpokenWord {
  readonly word: string
  readonly at: number
}

export class RecentBotSpeech {
  private spoken: SpokenWord[] = []

  constructor(
    private readonly windowMs = 3000,
    private readonly clock: () => number = () => performance.now(),
  ) {}

  noteWord(word: string, at: number): void {
    this.forgetOlderThanTwoWindows()
    for (const part of wordsIn(word)) this.spoken.push({ word: part, at })
  }

  /** Words spoken in [anchor - windowMs, anchor], normalised. The anchor is the duck time: the reading is silent
   *  after it, so "the last 3 s" means the last 3 s of speech the user could have picked up. */
  before(anchor: number): string[] {
    const opens = anchor - this.windowMs
    return this.spoken.filter(({ at }) => at >= opens && at <= anchor).map(({ word }) => word)
  }

  clear(): void {
    this.spoken = []
  }

  private forgetOlderThanTwoWindows(): void {
    const oldestKept = this.clock() - 2 * this.windowMs
    this.spoken = this.spoken.filter(({ at }) => at >= oldestKept)
  }
}

function wordsIn(reported: string): string[] {
  const text = normalised(reported)
  return text === '' ? [] : text.split(' ')
}
