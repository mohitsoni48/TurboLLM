import { describe, expect, it } from 'vitest'
import { normalised } from './cut-in'

describe('normalised', () => {
  it.each([
    ['Hello, World!', 'hello world'],
    ['Don\'t   stop', 'dont stop'],
    ['It’s fine.', 'its fine'],
    ['  mm-hmm  ', 'mm hmm'],
    ['[BLANK_AUDIO]', 'blank_audio'],
    ['Café, d\'accord', 'café daccord'],
    ['...', ''],
  ])('%j reads as %j', (text, expected) => {
    expect(normalised(text)).toBe(expected)
  })
})
