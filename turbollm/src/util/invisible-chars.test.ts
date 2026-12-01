import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isControl, isInvisibleOrSeparator, isPrivateUse } from './invisible-chars'

test('isInvisibleOrSeparator flags format characters, line and paragraph separators and surrogates', () => {
  const invisible = [
    '­', // soft hyphen (Cf)
    '​', // zero-width space
    '‏', // right-to-left mark
    '‮', // right-to-left override
    '⁠', // word joiner
    '⁦', // left-to-right isolate
    '﻿', // byte order mark
    ' ', // line separator (Zl)
    ' ', // paragraph separator (Zp)
    '\ud800', // lone surrogate (Cs)
    '\udfff',
    '\u{e0001}', // language tag (astral Cf)
    '\u{e007f}', // cancel tag (astral Cf)
  ]
  for (const ch of invisible) assert.equal(isInvisibleOrSeparator(ch), true, JSON.stringify(ch))
})

test('isInvisibleOrSeparator leaves visible text alone, including other scripts and emoji', () => {
  for (const ch of ['a', 'Z', '9', ' ', '.', 'é', 'ß', '中', 'Ж', '😀', ' ', ' ']) {
    assert.equal(isInvisibleOrSeparator(ch), false, JSON.stringify(ch))
  }
})

test('isInvisibleOrSeparator does not flag private-use or control characters (callers add those where they need them)', () => {
  assert.equal(isInvisibleOrSeparator(''), false)
  assert.equal(isInvisibleOrSeparator('\u0001'), false)
})

test('isPrivateUse flags the BMP and both astral private-use planes only', () => {
  for (const ch of ['', '', '\u{f0000}', '\u{10fffd}']) assert.equal(isPrivateUse(ch), true, JSON.stringify(ch))
  for (const ch of ['a', '\udfff', '豈', '😀']) assert.equal(isPrivateUse(ch), false, JSON.stringify(ch))
})

test('isControl flags C0 and C1 controls and DEL', () => {
  for (const ch of ['\u0000', '\u001f', '\u007f', '\u0080', '\u009f']) assert.equal(isControl(ch), true, JSON.stringify(ch))
  for (const ch of [' ', '~', ' ', 'a']) assert.equal(isControl(ch), false, JSON.stringify(ch))
})
