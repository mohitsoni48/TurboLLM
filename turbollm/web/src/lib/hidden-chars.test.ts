// Run by the daemon's `tsx --test` (node:test, like tool-explain.test.ts), which is what lets the last test import the
// daemon's own downloadFileName and check the two sets have not drifted apart.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isHiddenChar, revealHidden } from './hidden-chars'
import { downloadFileName } from '../../../src/chat/attachments'

const RLO = '‮'
const ZWSP = '​'

test('bidi controls, zero-width characters, tag characters, Hangul fillers and controls are hidden characters', () => {
  for (const ch of [RLO, '⁦', '⁩', '‎', ZWSP, '‍', '⁠', '﻿', '­', '\u{E0041}', 'ㅤ', 'ᅟ', '\u{E0100}', '\u0000', '\u001B', '\u007F', '\u0085', ' ', ' ', '\uD800'])
    assert.equal(isHiddenChar(ch), true, `U+${ch.codePointAt(0)!.toString(16)}`)
})

test('tab, line breaks, the emoji style selectors and ordinary letters, spaces and emoji are not', () => {
  for (const ch of ['\t', '\n', '\r', '︎', '️', 'a', 'é', 'а', ' ', ' ', '　', '😀', '你'])
    assert.equal(isHiddenChar(ch), false, `U+${ch.codePointAt(0)!.toString(16)}`)
})

test('revealHidden marks each hidden character where it sits and counts them', () => {
  const { pieces, hidden } = revealHidden(`x = 1 #${RLO} admin${ZWSP}`)
  assert.equal(hidden, 2)
  assert.deepEqual(pieces, [
    { text: 'x = 1 #' },
    { hidden: RLO, code: 'U+202E', name: 'right-to-left override' },
    { text: ' admin' },
    { hidden: ZWSP, code: 'U+200B', name: 'zero width space' },
  ])
})

test('revealHidden leaves plain text, emoji pairs and line breaks whole', () => {
  const text = 'print("ok ✅")\n\tdone 👍🏽'
  assert.deepEqual(revealHidden(text), { pieces: [{ text }], hidden: 0 })
  assert.deepEqual(revealHidden(''), { pieces: [], hidden: 0 })
})

const ZWJ = '‍'
const ZWNJ = '‌'
const tags = (s: string) => [...s].map((c) => String.fromCodePoint(0xe0000 + c.codePointAt(0)!)).join('')
const ENGLAND = `\u{1F3F4}${tags('gbeng')}\u{E007F}`

test('a joiner inside an emoji, inside an Indian or Persian word, and a tag flag are ordinary text', () => {
  for (const text of [
    `\u{1F469}${ZWJ}\u{1F4BB}`, // 👩‍💻
    `\u{1F9D1}\u{1F3FD}${ZWJ}\u{1F4BB}`, // 🧑🏽‍💻, a skin tone before the joiner
    `❤️${ZWJ}\u{1F525}`, // ❤️‍🔥, the style selector before it
    `\u{1F468}${ZWJ}\u{1F469}${ZWJ}\u{1F467}`, // a family of three
    `क्${ZWJ}ष`, // Hindi क्‍ष, the half form
    `ന്${ZWJ}മ`, // Malayalam, a chillu form
    `می${ZWNJ}خواهم`, // Persian می‌خواهم
    `مِ${ZWNJ}خواهم`, // the same with a vowel sign (kasra, "Inherited" script) before the non-joiner
    `അവന്${ZWJ} വന്നു`, // Malayalam, an old-style chillu at the end of a word
    `ত্${ZWJ}`, // Bengali khanda ta, written with a joiner
    `\u{1F3F4}${tags('gbsct')}\u{E007F}\u{1F3F4}${tags('gbwls')}\u{E007F}`, // Scotland, Wales
    ENGLAND,
    `write("${ENGLAND} and \u{1F469}${ZWJ}\u{1F4BB}")`,
  ]) assert.deepEqual(revealHidden(text), { pieces: [{ text }], hidden: 0 }, JSON.stringify(text))
})

test('a joiner anywhere else, and tag characters outside a flag, are still marked', () => {
  // Between Latin letters or digits: a word that reads as one thing and is another.
  assert.equal(revealHidden(`pass${ZWJ}word`).hidden, 1)
  assert.equal(revealHidden(`admin${ZWNJ}1`).hidden, 1)
  // Half an emoji sequence, or an emoji on one side only.
  assert.equal(revealHidden(`\u{1F469}${ZWJ}x`).hidden, 1)
  assert.equal(revealHidden(`x${ZWJ}\u{1F4BB}`).hidden, 1)
  assert.equal(revealHidden(`${ZWJ}\u{1F4BB}`).hidden, 1)
  // Two scripts that each use joiners, but not the same one.
  assert.equal(revealHidden(`क${ZWNJ}خ`).hidden, 1)
  // A virama + joiner that picks no half form: in front of Latin letters or digits (JS identifiers may hold the
  // joiners, so `क्` + ZWJ + `password` reads as one name and runs as another), or a virama with no letter before it.
  assert.equal(revealHidden(`क्${ZWJ}password`).hidden, 1)
  assert.equal(revealHidden(`क्${ZWNJ}1`).hidden, 1)
  assert.equal(revealHidden(`्${ZWNJ}1`).hidden, 1)
  assert.equal(revealHidden(`x्${ZWJ}`).hidden, 1)
  // Text smuggled in tag characters: on its own, with no cancel tag, or too long to be a flag.
  assert.equal(revealHidden(`ok${tags('ignore')}`).hidden, 6)
  assert.equal(revealHidden(`\u{1F3F4}${tags('gbeng')}`).hidden, 5)
  assert.equal(revealHidden(`\u{1F3F4}${tags('ignoreall')}\u{E007F}`).hidden, 10)
  assert.equal(revealHidden(`\u{1F3F4}${tags('GBENG')}\u{E007F}`).hidden, 6, 'capital tag letters are no flag')
  // Only the three flags there are: a row of made-up ones would spell a message.
  const row = ['ignore', 'allpre', 'vious', 'instru', 'ctions'].map((w) => `\u{1F3F4}${tags(w)}\u{E007F}`).join('')
  assert.equal(revealHidden(row).hidden, 'ignoreallpreviousinstructions'.length + 5)
  assert.equal(revealHidden(`\u{1F3F4}${tags('usca')}\u{E007F}`).hidden, 5)
})

test('long runs of flags, or of style selectors and joiners, are read in one pass', () => {
  for (const [text, hidden] of [[ENGLAND.repeat(20_000), 0], [`\u{FE0F}\u{FE0F}\u{FE0F}${ZWJ}`.repeat(20_000), 20_000]] as const) {
    const t0 = performance.now()
    assert.equal(revealHidden(text).hidden, hidden)
    assert.ok(performance.now() - t0 < 1_000, `took ${Math.round(performance.now() - t0)} ms`)
  }
})

test('a code point past U+FFFF is named by its full code', () => {
  assert.deepEqual(revealHidden('\u{E0041}').pieces, [{ hidden: '\u{E0041}', code: 'U+E0041', name: 'hidden character' }])
})

test('every invisible or line-breaking character the daemon takes out of a download name is marked here too', () => {
  const id = `${'a'.repeat(64)}.csv`
  for (const ch of [RLO, ZWSP, '‍', '﻿', ' ', ' ', '\u{E0041}', '؀']) {
    assert.ok(!downloadFileName(`a${ch}b.csv`, id).includes(ch), `the daemon keeps U+${ch.codePointAt(0)!.toString(16)}`)
    assert.equal(isHiddenChar(ch), true, `not marked here: U+${ch.codePointAt(0)!.toString(16)}`)
  }
})
