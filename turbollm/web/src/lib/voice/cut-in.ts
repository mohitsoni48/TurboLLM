// What the user's speech over a reply was, once whisper has transcribed it (ADR-500 decision 5, arch 2.4).
//
// PURE: no timers, no audio.

const APOSTROPHES = /['’]/g
const WORD_RUN = /[\p{L}\p{M}\p{N}_]+/gu

/** Text as compared for echo and backchannels: lower case, apostrophes dropped, word-character runs joined by one
 *  space (word characters as Python's Unicode \w, so accented words survive). */
export function normalised(text: string): string {
  return (text.toLowerCase().replace(APOSTROPHES, '').match(WORD_RUN) ?? []).join(' ')
}
