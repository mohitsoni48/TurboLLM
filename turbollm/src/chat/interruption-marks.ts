/** What the model is told after a reply the user stopped or talked over (ADR-464, ADR-500): the reply was cut to what
 *  they heard. Only in what the model reads; never stored in a message or shown. */
export const INTERRUPTED_MARK = '[interrupted by the user; they heard only this much]'
/** The same, for a reply none of which was heard: the question before it still needs its answer. */
export const INTERRUPTED_UNANSWERED = '[interrupted by the user before any of this reply was heard; the question above is still unanswered]'

/** Where a reply's opening stands against the notes above. A model can copy a note it read in the history as its own
 *  reply (e2e finding F-A: it answered with INTERRUPTED_UNANSWERED, which was saved, shown and read aloud), so the
 *  opening is held while it could still be a copied note, and a copied note is dropped. `held` is the text not yet
 *  released; `noteDropped` says a note was already cut from it; `noteCloser` is the quote that closes a dropped note
 *  copied in quotes, still to come; `settled` means the opening is past any note. */
export interface ReplyOpening { held: string; noteDropped: boolean; noteCloser: string; settled: boolean }

export const UNREAD_OPENING: ReplyOpening = { held: '', noteDropped: false, noteCloser: '', settled: false }

const NOTES = [INTERRUPTED_MARK, INTERRUPTED_UNANSWERED]
/** What both notes start with: a reply that ends while holding this much was cut off copying one. */
const NOTE_STEM = '[interrupted by the user'
/** Whitespace and at most one quote before a note: the note's own wrapping, dropped with it. */
const NOTE_WRAPPING = /^\s*(["'`“‘]?)/
const CLOSING_QUOTE: Readonly<Record<string, string>> = { '"': '"', "'": "'", '`': '`', '“': '”', '‘': '’' }

/** Reads the next piece of a reply's text; what may be shown of it so far. Only a note, its wrapping quote and the
 *  whitespace after it are dropped: the answer's own opening quote or code fence is kept (review CR-3). */
export function readReplyOpening(opening: ReplyOpening, text: string): { opening: ReplyOpening; shown: string } {
  if (opening.settled) return { opening, shown: text }
  let { held, noteDropped, noteCloser } = opening
  held += text
  for (;;) {
    if (held !== '') {
      held = withoutPrefix(held, noteCloser)
      noteCloser = ''
    }
    const { unwrapped, quote } = unwrapNote(held)
    const note = NOTES.find((n) => unwrapped.startsWith(n))
    if (note) {
      held = unwrapped.slice(note.length)
      noteDropped = true
      noteCloser = CLOSING_QUOTE[quote] ?? ''
      continue
    }
    if (unwrapped === '' || NOTES.some((n) => n.startsWith(unwrapped))) {
      return { opening: { held, noteDropped, noteCloser, settled: false }, shown: '' }
    }
    return { opening: { held: '', noteDropped, noteCloser, settled: true }, shown: releasable(held, noteDropped) }
  }
}

/** The reply has ended: what is still held and may be shown. A note cut off mid-copy is dropped. */
export function closeReplyOpening(opening: ReplyOpening): string {
  const held = withoutPrefix(opening.held, opening.noteCloser)
  if (unwrapNote(held).unwrapped.startsWith(NOTE_STEM)) return ''
  return releasable(held, opening.noteDropped)
}

/** Held text past a dropped note loses the whitespace that followed the note; otherwise it is shown as written. */
function releasable(held: string, noteDropped: boolean): string {
  return noteDropped ? held.trimStart() : held
}

function unwrapNote(held: string): { unwrapped: string; quote: string } {
  const [wrapping, quote] = NOTE_WRAPPING.exec(held) ?? ['', '']
  return { unwrapped: held.slice(wrapping.length), quote }
}

function withoutPrefix(text: string, prefix: string): string {
  return text.startsWith(prefix) ? text.slice(prefix.length) : text
}
