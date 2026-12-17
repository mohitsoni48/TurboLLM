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
/** A virama (halant) in one of those scripts: a joiner right after it picks the half form, a conjunct or a chillu even
 *  at the end of a word (Malayalam അവന്‍, Bengali ৎ written as ত്‍). */
const VIRAMA = /[्্੍્୍்్್്්]/u
const WORD_CHAR = /[\p{L}\p{N}]/u
/** Vowel signs shared by several scripts (Arabic fatha, kasra, …) belong to the "Inherited" script: they take the
 *  script of the letter they sit on. Combining marks only (the joiners are Inherited too, but format characters), and
 *  at most MAX_MARKS of them looked past, so a long run of marks costs no more than a short one. */
const INHERITED = /^(?=\p{Mn})\p{Script=Inherited}$/u
const MAX_MARKS = 3
/** The only tag-character flags there are, as their tag letters: England, Scotland, Wales (🏴 + tags + cancel tag).
 *  Tag characters anywhere else stay flagged, as they also smuggle text past a reader (the "ASCII smuggling" trick
 *  against chat models). Listing the three, rather than any short run of tags, keeps a row of flags from spelling a
 *  message. */
const BLACK_FLAG = '\u{1F3F4}'
const CANCEL_TAG = '\u{E007F}'
const TAG_FLAGS = new Set(['gbeng', 'gbsct', 'gbwls'])
const tagLetter = (ch: string | undefined): string | null => {
  const cp = ch?.codePointAt(0) ?? 0
  return (cp >= 0xe0030 && cp <= 0xe0039) || (cp >= 0xe0061 && cp <= 0xe007a) ? String.fromCodePoint(cp - 0xe0000) : null
}

/** The code-point offsets of every hidden character that is part of something shown as one visible thing: an emoji
 *  joined to an emoji, a joiner inside a word of a script that writes with them, a tag flag. One pass. */
function ordinaryInContext(chars: string[]): Set<number> {
  const ok = new Set<number>()
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]
    if (ch === BLACK_FLAG) {
      let letters = ''
      let j = i + 1
      for (let t = tagLetter(chars[j]); t && letters.length < 5; t = tagLetter(chars[++j])) letters += t
      if (chars[j] === CANCEL_TAG && TAG_FLAGS.has(letters)) {
        for (let k = i + 1; k <= j; k++) ok.add(k)
        i = j
      }
      continue
    }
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
    const prevRaw = chars[i - 1] ?? ''
    if (VIRAMA.test(prevRaw)) {
      // Only after a letter of the virama's own script, and before a letter of that script or the end of the word: a
      // virama + joiner in front of Latin letters or digits (`क्` + ZWJ + `password`) is text that reads as one name and
      // runs as another, as JS identifiers may hold the joiners.
      const script = JOINING_SCRIPTS.find((re) => re.test(prevRaw) && re.test(chars[i - 2] ?? ''))
      if (script && (script.test(next) || !WORD_CHAR.test(next))) {
        ok.add(i)
        continue
      }
    }
    let p = i - 1
    while (p > 0 && i - 1 - p < MAX_MARKS && INHERITED.test(chars[p])) p--
    const prev = chars[p] ?? ''
    if (JOINING_SCRIPTS.some((re) => re.test(prev) && re.test(next))) ok.add(i)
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
