// Characters that make text read differently from what it is (GitHub #52): shown wherever the user decides whether a
// tool call runs, so the code and arguments they approve are the ones that run. Bidi controls reorder what is shown
// (the "Trojan Source" trick: a comment that is really code), zero-width and other invisible characters hide text
// outright, and control characters can do either. Decided by Unicode property, not by a list kept here, so the set
// follows the browser's own Unicode data as it grows.
//
// Flagged, never removed or refused: a byte order mark or an emoji joiner can be there for a reason, and the user is
// the one deciding. Look-alike letters (a Cyrillic а for a Latin a) are a different problem and are not caught here.

/** Default-ignorable code points render as nothing (zero-width spaces and joiners, bidi controls, tag characters,
 *  Hangul fillers, variation selectors); Cf, Zl, Zp and lone surrogates are the set the daemon also takes out of a
 *  download's name (chat/attachments.ts downloadFileName); Cc are control characters. */
const HIDDEN = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Cc}]/u

/** Ordinary in code and arguments, and shown as what they are: tab and the line breaks, and the two variation
 *  selectors that only pick an emoji's text or colour style (U+FE0E, U+FE0F), which nearly every emoji a model writes
 *  carries. Flagging them would make the warning a constant, and a constant warning is one nobody reads. */
const ORDINARY = new Set(['\t', '\n', '\r', '︎', '️'])

/** Names for the hidden characters most used to mislead, for the marker's label (a screen reader reads it). */
const NAMES: Record<number, string> = {
  0x200b: 'zero width space',
  0x200c: 'zero width non-joiner',
  0x200d: 'zero width joiner',
  0x200e: 'left-to-right mark',
  0x200f: 'right-to-left mark',
  0x202a: 'left-to-right embedding',
  0x202b: 'right-to-left embedding',
  0x202c: 'pop directional formatting',
  0x202d: 'left-to-right override',
  0x202e: 'right-to-left override',
  0x2060: 'word joiner',
  0x2066: 'left-to-right isolate',
  0x2067: 'right-to-left isolate',
  0x2068: 'first strong isolate',
  0x2069: 'pop directional isolate',
  0xfeff: 'zero width no-break space',
  0x00ad: 'soft hyphen',
}

export function isHiddenChar(ch: string): boolean {
  return !ORDINARY.has(ch) && HIDDEN.test(ch)
}

/** A run of text as it is, or one hidden character with its code point (`U+202E`) and a name to read out. */
export type TextPiece = { text: string } | { hidden: string; code: string; name: string }

/** `text` in pieces, each hidden character on its own, and how many there are. Walks code points, so a lone surrogate
 *  is one piece and a pair is never split. */
export function revealHidden(text: string): { pieces: TextPiece[]; hidden: number } {
  const pieces: TextPiece[] = []
  let run = ''
  let hidden = 0
  for (const ch of text) {
    if (!isHiddenChar(ch)) {
      run += ch
      continue
    }
    if (run) pieces.push({ text: run })
    run = ''
    const cp = ch.codePointAt(0) ?? 0
    const code = `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`
    pieces.push({ hidden: ch, code, name: NAMES[cp] ?? 'hidden character' })
    hidden++
  }
  if (run) pieces.push({ text: run })
  return { pieces, hidden }
}
