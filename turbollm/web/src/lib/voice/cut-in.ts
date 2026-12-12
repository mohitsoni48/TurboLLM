// What the user's speech over a reply was, once whisper has transcribed it (ADR-500 decision 5, arch 2.4). Anything
// but `words` resumes the reading; `words` stops it and becomes the next turn.
//
// PURE: no timers, no audio.

export type CutInVerdict = 'echo' | 'backchannel' | 'non-speech' | 'words'

/** English only (debt D-4): a backchannel in another language reads as words, a stop rather than a resume. "hm" is
 *  how whisper may spell the end of "mm-hm". */
export const BACKCHANNEL_WORDS: ReadonlySet<string> = new Set(
  ['mm', 'hm', 'hmm', 'mhm', 'mmhmm', 'uh', 'huh', 'uhhuh', 'okay', 'ok', 'yeah', 'right'],
)

/** What whisper writes for silence or noise; trusted only for short speech, where the user saying them is unlikely. */
const SILENCE_HALLUCINATIONS: ReadonlySet<string> = new Set(['you', 'thank you', 'thanks for watching'])
const HALLUCINATION_MAX_MS = 600
const ONLY_TAGS = /^(\s*(\[[^\]]*\]|\([^)]*\)))*\s*$/
const ECHO_RUN_WORDS = 3
const ECHO_MIN_CONTENT_WORDS = 3
const ECHO_MIN_IN_ORDER_SHARE = 0.75

/** Words a question shares with any reading (articles, pronouns, auxiliaries, prepositions, conjunctions, question
 *  words): never evidence that the cut-in is the reading heard back. English only, like the backchannels (D-4). */
const STOP_WORDS: ReadonlySet<string> = new Set([
  'a', 'an', 'the',
  'i', 'me', 'my', 'you', 'your', 'he', 'him', 'his', 'she', 'her', 'it', 'its', 'we', 'us', 'our', 'they', 'them',
  'their', 'that', 'this', 'these', 'those',
  'is', 'are', 'was', 'were', 'be', 'been', 'am', 'do', 'does', 'did', 'have', 'has', 'had', 'can', 'could',
  'should', 'would', 'will', 'shall', 'may', 'might', 'must',
  'to', 'of', 'in', 'on', 'at', 'for', 'with', 'from', 'by', 'about', 'into',
  'and', 'or', 'but', 'so', 'if', 'then',
  'what', 'how', 'who', 'which', 'when', 'where', 'why',
])

const APOSTROPHES = /['’]/g
const WORD_RUN = /[\p{L}\p{M}\p{N}_]+/gu

/** In order: non-speech, backchannel, echo of the reading (newest three words as a run in `said`, or at least three
 *  content words and 75% of them said in the same order), words. */
export function classifyCutIn(text: string, said: readonly string[], speechMs: number): CutInVerdict {
  if (isNonSpeech(text, speechMs)) return 'non-speech'
  if (isBackchannel(text)) return 'backchannel'
  if (isEcho(text, said)) return 'echo'
  return 'words'
}

/** Text as compared for echo and backchannels: lower case, apostrophes dropped, word-character runs joined by one
 *  space (word characters as Python's Unicode \w, so accented words survive). */
export function normalised(text: string): string {
  return (text.toLowerCase().replace(APOSTROPHES, '').match(WORD_RUN) ?? []).join(' ')
}

export function isBackchannel(text: string): boolean {
  const words = normalisedWords(text)
  return words.length > 0 && words.every((word) => BACKCHANNEL_WORDS.has(word))
}

/** Only bracketed or parenthesised tags ([BLANK_AUDIO], (music)), or nothing; or, for speech under 600 ms, one of
 *  whisper's silence hallucinations. */
export function isNonSpeech(text: string, speechMs: number): boolean {
  if (ONLY_TAGS.test(text)) return true
  return speechMs < HALLUCINATION_MAX_MS && SILENCE_HALLUCINATIONS.has(normalised(text))
}

/** The newest words of the cut-in (up to three) said, in order and adjacent, by the reading. A shorter cut-in is
 *  matched whole: a leak of two words of the reply must resume it too. Or the reading said most of the cut-in's
 *  content words in the same order: whisper garbles echo ("well shaped his own hands" came back as "well shaped to
 *  the", e2e F-B), breaking the run, while a question about the reading shares its stop-words, not its content words
 *  in order (review CR-1). */
function isEcho(text: string, said: readonly string[]): boolean {
  const words = normalisedWords(text)
  const newest = words.slice(-ECHO_RUN_WORDS)
  return (newest.length > 0 && containsRun(said, newest)) || saidInOrder(contentWords(words), said)
}

function saidInOrder(content: readonly string[], said: readonly string[]): boolean {
  if (content.length < ECHO_MIN_CONTENT_WORDS) return false
  return longestCommonSubsequence(content, said) >= content.length * ECHO_MIN_IN_ORDER_SHARE
}

function contentWords(words: readonly string[]): string[] {
  return words.filter((word) => !STOP_WORDS.has(word))
}

function longestCommonSubsequence(a: readonly string[], b: readonly string[]): number {
  let previous = new Array<number>(b.length + 1).fill(0)
  for (const word of a) {
    const current = [0]
    b.forEach((other, j) => current.push(word === other ? previous[j] + 1 : Math.max(previous[j + 1], current[j])))
    previous = current
  }
  return previous[b.length]
}

function containsRun(said: readonly string[], run: readonly string[]): boolean {
  for (let start = 0; start + run.length <= said.length; start++) {
    if (run.every((word, offset) => said[start + offset] === word)) return true
  }
  return false
}

/** The words of `text`, each normalised. */
export function normalisedWords(text: string): string[] {
  const words = normalised(text)
  return words === '' ? [] : words.split(' ')
}
