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
