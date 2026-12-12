// What the hands-free conversation loop hears a reply through (arch 3.4): the browser's speaker reading the reply's
// text (tts.ts), or the player of a spoken reply's own audio (stream-player.ts). The loop needs only to know what is
// being read, how the last reading ended, when that changes, and how to stop it; a voice that can tell what of its
// reading was heard also offers interrupt() (the speaker; not the stream player, arch A12).
import type { HeardReading } from './tts'

export interface ReplyVoice {
  /** The id of the reply being read now, or null when nothing is. */
  activeId(): string | null
  /** How the last reading ended: whether it reached the end. */
  lastOutcome(): { id: string; completed: boolean } | null
  /** Called whenever what is being read changes. Returns the unsubscribe. */
  subscribe(listener: () => void): () => void
  stop(): void
  /** Stop, saying what of the reading was heard (null when nothing was being read). */
  interrupt?(): HeardReading | null
  /** Hold the reading while speech heard over it is confirmed (arch §1.3 `duck`); unduck goes on from where it was
   *  held. Only the speaker offers them: a voice without them keeps the mic gate closed during a reply (arch A12). */
  duck?(): void
  unduck?(): void
  /** How loud the reading sounds now (the RMS of its samples), null while it reads nothing. Only a voice that plays
   *  the audio itself can tell (the stream player; not the speaker, whose audio the page never sees). */
  level?(): number | null
}
