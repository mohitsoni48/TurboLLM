import { describe, expect, it } from 'vitest'
import { BACKCHANNEL_WORDS, classifyCutIn, isBackchannel, isNonSpeech, normalised, normalisedWords } from './cut-in'

const LONG = 1200
const SAID = ['the', 'forecast', 'for', 'tuesday', 'is', 'rain', 'in', 'the', 'morning']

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

describe('normalisedWords', () => {
  it('splits normalised text into its words, and nothing speakable into none', () => {
    expect(normalisedWords('Well-known, isn\'t it?')).toEqual(['well', 'known', 'isnt', 'it'])
    expect(normalisedWords(' — ')).toEqual([])
  })
})

describe('BACKCHANNEL_WORDS', () => {
  it('are the words the design lists, and the "hm" whisper writes in "mm-hm"', () => {
    expect([...BACKCHANNEL_WORDS].sort()).toEqual(
      ['hm', 'hmm', 'huh', 'mhm', 'mm', 'mmhmm', 'ok', 'okay', 'right', 'uh', 'uhhuh', 'yeah'].sort(),
    )
  })
})

describe('isBackchannel', () => {
  it.each(['Mm-hmm.', 'Uh-huh', 'Okay.', 'okay okay', 'Yeah, right.', 'Mhm', 'OK', 'Hm.', 'Mm-hm', 'mm hm', 'Mmhmm', 'Hmm.'])('%j is a backchannel', (text) => {
    expect(isBackchannel(text)).toBe(true)
  })

  it.each(['okay wait', 'yeah but what about Tuesday', 'ja', 'd\'accord', ''])('%j is not', (text) => {
    expect(isBackchannel(text)).toBe(false)
  })
})

describe('isNonSpeech', () => {
  it.each(['[BLANK_AUDIO]', '(music)', '[noise]', ' [Music] (applause) ', '', '  '])(
    '%j is non-speech at any length',
    (text) => {
      expect(isNonSpeech(text, LONG)).toBe(true)
    },
  )

  it.each(['you', 'You.', 'Thank you.', 'thank you', 'Thanks for watching!'])(
    '%j under 600 ms is a whisper silence hallucination',
    (text) => {
      expect(isNonSpeech(text, 599)).toBe(true)
    },
  )

  it.each(['Thank you.', 'you'])('%j at 600 ms or more is what the user said', (text) => {
    expect(isNonSpeech(text, 600)).toBe(false)
  })

  it.each(['[noise] stop', 'stop (music)', 'thank you so much'])('%j holds words, so it is speech', (text) => {
    expect(isNonSpeech(text, 300)).toBe(false)
  })
})

describe('classifyCutIn', () => {
  it('reads a whisper silence tag as non-speech', () => {
    expect(classifyCutIn('[BLANK_AUDIO]', SAID, LONG)).toBe('non-speech')
  })

  it('reads a short "thank you" as non-speech before checking it against what was said', () => {
    expect(classifyCutIn('Thank you.', ['thank', 'you'], 400)).toBe('non-speech')
  })

  it('reads "okay okay" as a backchannel', () => {
    expect(classifyCutIn('Okay, okay.', SAID, LONG)).toBe('backchannel')
  })

  it('reads a backchannel the reading also said as a backchannel, not echo', () => {
    expect(classifyCutIn('Right.', ['that', 'is', 'right'], LONG)).toBe('backchannel')
  })

  it('reads the newest three words, said in order by the reading, as echo', () => {
    expect(classifyCutIn('Rain in the morning.', SAID, LONG)).toBe('echo')
  })

  it('needs the three words as one run: the same words apart are not echo', () => {
    expect(classifyCutIn('Tuesday rain morning', SAID, LONG)).toBe('words')
  })

  it('looks only at the newest three words, so speech that ends in echo is echo', () => {
    expect(classifyCutIn('Hey, is rain in', SAID, LONG)).toBe('echo')
  })

  it('reads a cut-in of fewer than three words as echo when the reading said it as a run', () => {
    expect(classifyCutIn('Tuesday is', SAID, LONG)).toBe('echo')
  })

  it('reads "wait stop" as words', () => {
    expect(classifyCutIn('Wait, stop.', SAID, LONG)).toBe('words')
  })

  it('reads anything when nothing was said lately as words', () => {
    expect(classifyCutIn('the morning', [], LONG)).toBe('words')
  })

  it('reads a long "thank you" as words', () => {
    expect(classifyCutIn('Thank you.', SAID, 900)).toBe('words')
  })

  it.each(['ja', 'd\'accord'])('reads the non-English backchannel %j as words (debt D-4)', (text) => {
    expect(classifyCutIn(text, SAID, LONG)).toBe('words')
  })
})
