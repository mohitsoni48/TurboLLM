// How much of a reply's Markdown its listener heard, measured from what was read aloud (ADR-500 decision 6, arch 2.5).
//
// The speaker reads `speakableText` of the reply, not the Markdown, and what it reports heard is that spoken text. The
// daemon cuts the saved Markdown, so the page maps one onto the other here: the cut is a sentence or line end whose
// spoken words are no more than the words heard. Word counts, not strings, so the small differences between the
// spoken text of a reply still streaming and of the finished one do not move the cut (a sentence snap, never a
// word-level cut: ADR-486). A reply may still be streaming, so a cut never lands inside a code block or reasoning
// that has not closed yet, nor after markup still waiting for its words.
//
// PURE: strings in, a number out.

import { sentenceEnds, speakableText } from './speakable'

/** The number of characters of `markdown`, from its start, that were heard; 0 when nothing was. */
export function heardMarkdownChars(markdown: string, heardSpoken: string): number {
  const wordsHeard = wordCount(heardSpoken)
  if (wordsHeard === 0) return 0
  return furthestCutWithin(markdown, cutPoints(markdown), wordsHeard)
}

/** The size rule: the furthest cut point whose spoken words are no more than the words heard (arch 2.5's "largest").
 *  Every point is checked: the spoken words of a prefix do not always grow with its length (markup stripped through to
 *  the end of a prefix speaks nothing), so the scan cannot stop at the first point past the words heard. */
function furthestCutWithin(markdown: string, points: number[], wordsHeard: number): number {
  let cut = 0
  for (const point of points) {
    if (spokenWords(markdown.slice(0, point)) <= wordsHeard) cut = point
  }
  return cut
}

/** Where the Markdown may be cut, ascending: after each sentence end (and the space after it) and each line end where
 *  no code block or reasoning is still open, and at the end of the text when that is a clean end. */
function cutPoints(markdown: string): number[] {
  const lineEnds = [...markdown.matchAll(/\n/g)].map((m) => m.index + 1)
  const inside = [...new Set([...sentenceEnds(markdown), ...lineEnds])]
    .filter((point) => point < markdown.length && !leavesBlockOpen(markdown.slice(0, point)))
    .sort((a, b) => a - b)
  return endIsCleanCut(markdown, inside) ? [...inside, markdown.length] : inside
}

/** The end of the text is a cut where nothing is open there, and it ends a sentence, a line or a code block, or what
 *  it adds after the last cut before it is words, not markup waiting for them. */
function endIsCleanCut(markdown: string, before: number[]): boolean {
  if (leavesBlockOpen(markdown)) return false
  if (sentenceEnds(markdown).includes(markdown.length) || markdown.endsWith('\n') || endsOnClosedFence(markdown)) return true
  const lastCut = before.at(-1) ?? 0
  return spokenWords(markdown) > spokenWords(markdown.slice(0, lastCut))
}

/** Whether `prefix` ends inside a code fence or reasoning that has not closed (speakableText drops either through to
 *  the end of the text, so a cut there would take the rest of the block with it). */
function leavesBlockOpen(prefix: string): boolean {
  return openFence(prefix) !== null || leavesReasoningOpen(prefix)
}

function leavesReasoningOpen(prefix: string): boolean {
  const lower = prefix.toLowerCase()
  return lower.lastIndexOf('<think>') > lower.lastIndexOf('</think>')
}

function endsOnClosedFence(markdown: string): boolean {
  const lastLine = markdown.slice(markdown.lastIndexOf('\n') + 1)
  return CLOSING_FENCE.test(lastLine) && openFence(markdown.slice(0, markdown.lastIndexOf('\n') + 1)) !== null
}

const FENCE = /^[ \t]*(```|~~~)/
const CLOSING_FENCE = /^[ \t]*(```|~~~)[ \t]*$/

/** The marker of the code fence open at the end of `prefix`, or null. A fence is closed by a line of the same marker
 *  alone, the rule speakableText uses. */
function openFence(prefix: string): string | null {
  let open: string | null = null
  for (const line of prefix.split('\n')) {
    const marker = FENCE.exec(line)?.[1]
    if (marker === undefined) continue
    if (open === null) open = marker
    else if (marker === open && CLOSING_FENCE.test(line)) open = null
  }
  return open
}

function spokenWords(markdown: string): number {
  return wordCount(speakableText(markdown))
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length
}
