import { describe, expect, it } from 'vitest'
import { ENGLISH_FILLERS, FillerGate, RotatingFillers, FILLER_LANGUAGE, toolCallAsksForFiller, type FillerLoop } from './fillers'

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

// Review P5 F-1: every condition of the filler rule, in one table (founder decision 4, review P5 B-1, B-2, B-6).
describe('toolCallAsksForFiller', () => {
  const where = { convId: 'c1', replyId: 'r1' }
  const loop: FillerLoop = { chatKey: 'c1', followedReply: 'r1', cascade: true, browserSpeaksReply: true, reading: null, language: null }
  const running = { status: 'pending' as const, running: true }

  it.each([
    ['a call running without asking, in the followed reply', running, where, loop, true],
    ['the announce (pending, not yet running)', { status: 'pending' as const }, where, loop, false],
    ['a call waiting for approval', { status: 'awaiting_approval' as const }, where, loop, false],
    ['a call that finished', { status: 'done' as const }, where, loop, false],
    ['a turn not counted as cascade', running, where, { ...loop, cascade: false }, false],
    ['a reply heard through its own voice', running, where, { ...loop, browserSpeaksReply: false }, false],
    ['another chat', running, { ...where, convId: 'c2' }, loop, false],
    ['another reply', running, { ...where, replyId: 'r2' }, loop, false],
    ['a conversation read in English', running, where, { ...loop, language: FILLER_LANGUAGE }, true],
    ['a conversation read in Spanish', running, where, { ...loop, language: 'es' }, false],
    ['the reply itself being read', running, where, { ...loop, reading: 'r1' }, true],
    ['another message being read (a Speak button)', running, where, { ...loop, reading: 'm2' }, false],
  ] as const)('%s → %s', (_what, call, at, state, asks) => {
    expect(toolCallAsksForFiller(call, at, state)).toBe(asks)
  })
})
