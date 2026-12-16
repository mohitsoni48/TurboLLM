// Character-class checks written as code-point ranges, not as `\p{Cf}`-style regex literals: the embedded Android
// runtime (nodejs-mobile, Node 18 without full ICU data) cannot parse a `\p{...}` literal at all, and the failure is at
// module load, so one such literal aborts the whole app at launch (no-unicode-property-regex.test.ts guards this).
// The ranges follow Unicode 15's general categories; a code point Unicode adds later is not covered until listed here.

type Range = readonly [first: number, last: number]

/** Category Cf (format characters: soft hyphen, zero-width space, bidi marks, overrides and isolates, BOM, tags). */
const FORMAT: readonly Range[] = [
  [0x00ad, 0x00ad], [0x0600, 0x0605], [0x061c, 0x061c], [0x06dd, 0x06dd], [0x070f, 0x070f], [0x0890, 0x0891],
  [0x08e2, 0x08e2], [0x180e, 0x180e], [0x200b, 0x200f], [0x202a, 0x202e], [0x2060, 0x2064], [0x2066, 0x206f],
  [0xfeff, 0xfeff], [0xfff9, 0xfffb], [0x110bd, 0x110bd], [0x110cd, 0x110cd], [0x13430, 0x13440],
  [0x1bca0, 0x1bca3], [0x1d173, 0x1d17a], [0xe0001, 0xe0001], [0xe0020, 0xe007f],
]
/** Categories Zl and Zp (line and paragraph separators), then Cs (UTF-16 surrogates, so a lone one). */
const SEPARATOR_OR_SURROGATE: readonly Range[] = [[0x2028, 0x2029], [0xd800, 0xdfff]]
const PRIVATE_USE: readonly Range[] = [[0xe000, 0xf8ff], [0xf0000, 0xffffd], [0x100000, 0x10fffd]]
const CONTROL: readonly Range[] = [[0x00, 0x1f], [0x7f, 0x9f]]

function inRanges(ch: string, ranges: readonly Range[]): boolean {
  const codePoint = ch.codePointAt(0)
  return codePoint !== undefined && ranges.some(([first, last]) => codePoint >= first && codePoint <= last)
}

/** Invisible format characters (a right-to-left override, a zero-width space), line and paragraph separators, and lone
 *  surrogates: the ones that make a name read differently from what it is. */
export function isInvisibleOrSeparator(ch: string): boolean {
  return inRanges(ch, FORMAT) || inRanges(ch, SEPARATOR_OR_SURROGATE)
}

export function isPrivateUse(ch: string): boolean {
  return inRanges(ch, PRIVATE_USE)
}

/** C0 and C1 controls and DEL. */
export function isControl(ch: string): boolean {
  return inRanges(ch, CONTROL)
}
