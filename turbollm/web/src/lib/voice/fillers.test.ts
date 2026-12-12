import { describe, expect, it } from 'vitest'
import { ENGLISH_FILLERS, FillerGate, RotatingFillers } from './fillers'

/** A repeatable stand-in for Math.random (a small linear congruential generator). */
function seededRandom(seed: number): () => number {
  let state = seed
  return () => {
    state = (state * 1664525 + 1013904223) % 2 ** 32
    return state / 2 ** 32
  }
}

function draws(fillers: RotatingFillers, count: number): string[] {
  return Array.from({ length: count }, () => fillers.next())
}

describe('ENGLISH_FILLERS', () => {
  it('are the six phrases the design gives', () => {
    expect(ENGLISH_FILLERS).toEqual([
      'Let me check that.',
      'One moment while I look that up.',
      'Give me a second to check.',
      'Let me take a look.',
      'Just a moment, I\'m checking that now.',
      'Bear with me while I look into it.',
    ])
  })
})

describe('RotatingFillers', () => {
  it('never says the same phrase twice in a row, across rounds too', () => {
    for (const seed of [1, 7, 42, 2026]) {
      const said = draws(new RotatingFillers(ENGLISH_FILLERS, seededRandom(seed)), 100)
      said.slice(1).forEach((phrase, i) => expect(phrase, `seed ${seed}, draw ${i + 1}`).not.toBe(said[i]))
    }
  })

  it('says every phrase once in each round', () => {
    const rounds = ENGLISH_FILLERS.length
    const said = draws(new RotatingFillers(ENGLISH_FILLERS, seededRandom(3)), rounds * 10)
    for (let start = 0; start < said.length; start += rounds) {
      expect([...said.slice(start, start + rounds)].sort()).toEqual([...ENGLISH_FILLERS].sort())
    }
  })

  it('shuffles: two seeds give two orders', () => {
    const first = draws(new RotatingFillers(ENGLISH_FILLERS, seededRandom(1)), 6)
    const second = draws(new RotatingFillers(ENGLISH_FILLERS, seededRandom(99)), 6)
    expect(first).not.toEqual(second)
  })

  it('keeps saying the only phrase it has', () => {
    expect(draws(new RotatingFillers(['One moment.'], seededRandom(5)), 3)).toEqual(['One moment.', 'One moment.', 'One moment.'])
  })
})

describe('FillerGate', () => {
  it('lets a reply have one filler, then no more', () => {
    const gate = new FillerGate()
    expect(gate.shouldSpeak('reply-1')).toBe(true)
    expect(gate.shouldSpeak('reply-1')).toBe(false)
    expect(gate.shouldSpeak('reply-1')).toBe(false)
  })

  it('lets each reply have its own', () => {
    const gate = new FillerGate()
    expect(gate.shouldSpeak('reply-1')).toBe(true)
    expect(gate.shouldSpeak('reply-2')).toBe(true)
  })
})
