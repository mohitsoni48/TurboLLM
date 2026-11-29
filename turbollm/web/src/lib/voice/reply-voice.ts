// What the hands-free conversation loop hears a reply through (arch 3.4): the browser's speaker reading the reply's
// text (tts.ts), or the player of a spoken reply's own audio (stream-player.ts). The loop needs only to know what is
// being read, how the last reading ended, when that changes, and how to stop it.

export interface ReplyVoice {
  /** The id of the reply being read now, or null when nothing is. */
  activeId(): string | null
  /** How the last reading ended: whether it reached the end. */
  lastOutcome(): { id: string; completed: boolean } | null
  /** Called whenever what is being read changes. Returns the unsubscribe. */
  subscribe(listener: () => void): () => void
  stop(): void
}
