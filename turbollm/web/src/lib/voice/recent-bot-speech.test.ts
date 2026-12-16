import { describe, expect, it } from 'vitest'
import { RecentBotSpeech } from './recent-bot-speech'

function fakeClock(start = 0): { now: () => number; set: (at: number) => void } {
  let current = start
  return { now: () => current, set: (at) => { current = at } }
}

describe('RecentBotSpeech', () => {
  it('gives the words spoken in the window before the anchor, in the order they were said', () => {
    const recent = new RecentBotSpeech(3000, fakeClock(5000).now)
    recent.noteWord('The', 1500)
    recent.noteWord('weather', 3000)
    recent.noteWord('is', 4000)
    recent.noteWord('sunny', 5000)
    expect(recent.before(5000)).toEqual(['weather', 'is', 'sunny'])
  })

  it('includes a word said exactly at either edge of the window', () => {
    const recent = new RecentBotSpeech(3000, fakeClock(4000).now)
    recent.noteWord('first', 1000)
    recent.noteWord('last', 4000)
    expect(recent.before(4000)).toEqual(['first', 'last'])
  })

  it('leaves out a word said after the anchor: the reading was silent from the duck on', () => {
    const recent = new RecentBotSpeech(3000, fakeClock(5000).now)
    recent.noteWord('heard', 3900)
    recent.noteWord('later', 4001)
    expect(recent.before(4000)).toEqual(['heard'])
  })

  it('leaves out a word said just before the window opens', () => {
    const recent = new RecentBotSpeech(3000, fakeClock(4000).now)
    recent.noteWord('old', 999)
    recent.noteWord('new', 1000)
    expect(recent.before(4000)).toEqual(['new'])
  })

  it('normalises each word: lower case, apostrophes and punctuation dropped', () => {
    const recent = new RecentBotSpeech(3000, fakeClock(100).now)
    recent.noteWord('Hello,', 10)
    recent.noteWord('DON\'T', 20)
    recent.noteWord('“stop.”', 30)
    expect(recent.before(100)).toEqual(['hello', 'dont', 'stop'])
  })

  it('splits a word the speech engine reported joined into the words it holds', () => {
    const recent = new RecentBotSpeech(3000, fakeClock(100).now)
    recent.noteWord('well-known', 10)
    expect(recent.before(100)).toEqual(['well', 'known'])
  })

  it('ignores a reported word with nothing speakable in it', () => {
    const recent = new RecentBotSpeech(3000, fakeClock(100).now)
    recent.noteWord('—', 10)
    recent.noteWord('ok', 20)
    expect(recent.before(100)).toEqual(['ok'])
  })

  it('forgets every word on clear', () => {
    const recent = new RecentBotSpeech(3000, fakeClock(100).now)
    recent.noteWord('gone', 10)
    recent.clear()
    expect(recent.before(100)).toEqual([])
  })

  it('drops words older than twice the window whenever a word is noted, so it never grows without bound', () => {
    const clock = fakeClock(0)
    const recent = new RecentBotSpeech(3000, clock.now)
    recent.noteWord('ancient', 0)
    clock.set(6001)
    recent.noteWord('fresh', 6001)
    expect(recent.before(3000)).toEqual([])
    expect(recent.before(6001)).toEqual(['fresh'])
  })

  it('keeps a word exactly twice the window old', () => {
    const clock = fakeClock(0)
    const recent = new RecentBotSpeech(3000, clock.now)
    recent.noteWord('kept', 0)
    clock.set(6000)
    recent.noteWord('fresh', 6000)
    expect(recent.before(3000)).toEqual(['kept'])
  })

  it('defaults to a 3 s window', () => {
    const recent = new RecentBotSpeech(undefined, fakeClock(10_000).now)
    recent.noteWord('outside', 6999)
    recent.noteWord('inside', 7000)
    expect(recent.before(10_000)).toEqual(['inside'])
  })
})
