// Characters that make text read differently from what it is (GitHub #52): shown wherever the user decides whether a
// tool call runs, so the code and arguments they approve are the ones that run. Bidi controls reorder what is shown
// (the "Trojan Source" trick: a comment that is really code), zero-width and other invisible characters hide text
// outright, and control characters can do either. Decided by Unicode property, not by a list kept here, so the set
// follows the browser's own Unicode data as it grows.
//
// Flagged, never removed or refused: a byte order mark or a stray joiner can be there for a reason, and the user is
// the one deciding. A joiner inside an emoji (👩‍💻), inside a word of a script that writes with joiners (Hindi,
// Persian), or the tags of a flag (🏴 England) is not flagged at all: it is part of what the user sees. Look-alike letters (a Cyrillic а for a Latin a) are a different problem and are not caught here.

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

const ZWNJ = '‌'
const ZWJ = '‍'
const EMOJI = /\p{Extended_Pictographic}/u
/** What may sit between an emoji and the joiner after it: a skin tone or the emoji style selector (🧑🏽‍💻, ❤️‍🔥). */
const EMOJI_TAIL = /[\p{Emoji_Modifier}️]/u
/** Scripts whose writing uses the joiners: the Indian scripts, where they pick a half form or a conjunct (क्‍ष), and
 *  Sinhala and Arabic script, where the non-joiner keeps two letters apart (Persian می‌خواهم). Both neighbours must be
 *  letters or marks of the same one. A joiner between Latin letters or digits is left flagged: that is where text that
 *  reads as one word and runs as another hides. */
const JOINING_SCRIPTS = ['Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Oriya', 'Tamil', 'Telugu', 'Kannada', 'Malayalam', 'Sinhala', 'Arabic']
  .map((s) => new RegExp(`^(?=[\\p{L}\\p{M}])\\p{Script=${s}}$`, 'u'))
/** A flag made of tag characters (🏴 + gbeng + cancel tag: England, Scotland, Wales): the black flag, two to seven tag
 *  letters or digits, the cancel tag. Tag characters anywhere else stay flagged, as they also smuggle text past a
 *  reader (the "ASCII smuggling" trick against chat models), and a length cap keeps a long message from hiding inside
 *  a flag. */
const TAG_FLAG = /\u{1F3F4}[\u{E0030}-\u{E0039}\u{E0061}-\u{E007A}]{2,7}\u{E007F}/gu

/** The code-point offsets of every hidden character that is part of something shown as one visible thing: an emoji
 *  joined to an emoji, a joiner inside a word of a script that writes with them, a tag flag. */
function ordinaryInContext(chars: string[]): Set<number> {
  const ok = new Set<number>()
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    if (ch !== ZWJ && ch !== ZWNJ) continue
    const next = chars[i + 1] ?? ''
    if (ch === ZWJ) {
      let j = i - 1
      while (j >= 0 && EMOJI_TAIL.test(chars[j])) j--
      if (j >= 0 && EMOJI.test(chars[j]) && EMOJI.test(next)) {
        ok.add(i)
        continue
      }
    }
    const prev = chars[i - 1] ?? ''
    if (JOINING_SCRIPTS.some((re) => re.test(prev) && re.test(next))) ok.add(i)
  }
  // Tag flags, found on the string and mapped back to code-point offsets.
  const text = chars.join('')
  for (const m of text.matchAll(TAG_FLAG)) {
    const start = [...text.slice(0, m.index)].length
    const len = [...m[0]].length
    for (let k = start + 1; k < start + len; k++) ok.add(k)
  }
  return ok
}

/** `text` in pieces, each hidden character on its own, and how many there are. Walks code points, so a lone surrogate
 *  is one piece and a pair is never split. A hidden character that is part of something shown as one visible thing
 *  (ordinaryInContext) is ordinary text there. */
export function revealHidden(text: string): { pieces: TextPiece[]; hidden: number } {
  const pieces: TextPiece[] = []
  let run = ''
  let hidden = 0
  const chars = [...text]
  const ordinary = ordinaryInContext(chars)
  for (const [i, ch] of chars.entries()) {
    if (!isHiddenChar(ch) || ordinary.has(i)) {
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
