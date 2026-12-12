// How much of a reply's Markdown its listener heard, measured from what was read aloud (ADR-500 decision 6, arch 2.5).
//
// The speaker reads `speakableText` of the reply, not the Markdown, and what it reports heard is that spoken text. The
// daemon cuts the saved Markdown, so the page maps one onto the other here: the cut is the furthest sentence or line
// end whose spoken words are no more than the words heard. Word counts, not strings, so the small differences between
// the spoken text of a reply still streaming and of the finished one do not move the cut (a sentence snap, never a
// word-level cut: ADR-486).
//
// PURE: strings in, a number out.

import { SENTENCE_END, speakableText } from './speakable'

/** The number of characters of `markdown`, from its start, that were heard; 0 when not even its first sentence was. */
export function heardMarkdownChars(markdown: string, heardSpoken: string): number {
  const wordsHeard = wordCount(heardSpoken)
  let heard = 0
  for (const end of cutPoints(markdown)) {
    if (end > heard && wordCount(speakableText(markdown.slice(0, end))) <= wordsHeard) heard = end
  }
  return heard
}

/** Where the Markdown may be cut: after each sentence end (and the space after it), each line end, and at its end. */
function cutPoints(markdown: string): number[] {
  const sentenceEnds = [...markdown.matchAll(new RegExp(SENTENCE_END.source, SENTENCE_END.flags))].map((m) => m.index + m[0].length)
  const lineEnds = [...markdown.matchAll(/\n/g)].map((m) => m.index + 1)
  return [...sentenceEnds, ...lineEnds, markdown.length]
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length
}
