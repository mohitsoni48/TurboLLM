/** What the model is told after a reply the user stopped or talked over (ADR-464, ADR-500): the reply was cut to what
 *  they heard. Only in what the model reads; never stored in a message or shown. */
export const INTERRUPTED_MARK = '[interrupted by the user; they heard only this much]'
/** The same, for a reply none of which was heard: the question before it still needs its answer. */
export const INTERRUPTED_UNANSWERED = '[interrupted by the user before any of this reply was heard; the question above is still unanswered]'

/** Where a reply's opening stands against the notes above. A model can copy a note it read in the history as its own
 *  reply (e2e finding F-A: it answered with INTERRUPTED_UNANSWERED, which was saved, shown and read aloud), so the
 *  opening is held while it could still be a copied note, and a copied note is dropped. `held` is the text not yet
 *  released; `noteDropped` says a note was already cut from it; `settled` means the opening is past any note. */
export interface ReplyOpening { held: string; noteDropped: boolean; settled: boolean }

export const UNREAD_OPENING: ReplyOpening = { held: '', noteDropped: false, settled: false }

const NOTES = [INTERRUPTED_MARK, INTERRUPTED_UNANSWERED]
/** What both notes start with: a reply that ends while holding this much was cut off copying one. */
const NOTE_STEM = '[interrupted by the user'
const WRAPPING = /^[\s"'`“”‘’]*/

/** Reads the next piece of a reply's text; what may be shown of it so far. */
export function readReplyOpening(opening: ReplyOpening, text: string): { opening: ReplyOpening; shown: string } {
  if (opening.settled) return { opening, shown: text }
  let { held, noteDropped } = opening
  held += text
  for (;;) {
    const unwrapped = held.replace(WRAPPING, '')
    const note = NOTES.find((n) => unwrapped.startsWith(n))
    if (note) {
      held = unwrapped.slice(note.length)
      noteDropped = true
      continue
    }
    if (unwrapped === '' || NOTES.some((n) => n.startsWith(unwrapped))) return { opening: { held, noteDropped, settled: false }, shown: '' }
    return { opening: { held: '', noteDropped, settled: true }, shown: noteDropped ? unwrapped : held }
  }
}

/** The reply has ended: what is still held and may be shown. A note cut off mid-copy is dropped. */
export function closeReplyOpening(opening: ReplyOpening): string {
  const unwrapped = opening.held.replace(WRAPPING, '')
  if (unwrapped.startsWith(NOTE_STEM)) return ''
  return opening.noteDropped ? unwrapped : opening.held
}
