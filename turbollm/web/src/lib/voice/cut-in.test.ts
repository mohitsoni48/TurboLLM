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

  it("needs the reading's order: the same words apart and out of order are not echo", () => {
    expect(classifyCutIn('Morning rain Tuesday', SAID, LONG)).toBe('words')
  })

  it('looks only at the newest three words, so speech that ends in echo is echo', () => {
    expect(classifyCutIn('Hey, is rain in', SAID, LONG)).toBe('echo')
  })

  it('reads a cut-in of fewer than three words as echo when the reading said it as a run', () => {
    expect(classifyCutIn('Tuesday is', SAID, LONG)).toBe('echo')
  })

  describe('echo whisper garbled (e2e F-B)', () => {
    const READING = normalisedWords('I noticed how white and well shaped his own hands were')
    const UNRELATED = normalisedWords('The forecast for Tuesday is rain in the morning, clearing by noon')

    it('reads the reading misheard at its end as echo when most of its words were said', () => {
      expect(classifyCutIn('I noticed how white and well shaped to the', READING, LONG)).toBe('echo')
    })

    it.each(['Wait, stop.', 'No, actually, tell me about Tokyo.'])('reads %j over an unrelated reading as words', (text) => {
      expect(classifyCutIn(text, UNRELATED, LONG)).toBe('words')
    })

    it.each([
      'What will it be like in Paris?',
      'How about the weather in Berlin then?',
    ])('reads the question %j, sharing one or two common words with the reading, as words', (text) => {
      expect(classifyCutIn(text, UNRELATED, LONG)).toBe('words')
    })

    it('reads a question sharing three of its six words with the reading as words', () => {
      expect(classifyCutIn('Is it rainy in the city?', UNRELATED, LONG)).toBe('words')
    })

    it('needs three said words: two of two said apart are not echo', () => {
      expect(classifyCutIn('morning Tuesday', UNRELATED, LONG)).toBe('words')
    })
  })

  describe('questions about the reading are words, not echo (review CR-1)', () => {
    it.each([
      ['The meeting is at three in the afternoon', 'What is the meeting?'],
      ['the weather in Paris is going to be nice and warm', 'Is it going to rain?'],
      ['so you can add the onions to the pan', 'Can I add the garlic?'],
      ['so you should take the train to the airport', 'Should I take the bus?'],
    ])('over %j, %j is words', (reading, question) => {
      expect(classifyCutIn(question, normalisedWords(reading), LONG)).toBe('words')
    })

    it('counts only content words: the stop-words a question shares with the reading do not make it echo', () => {
      const reading = normalisedWords('It is what you said it is, and that is how it was')
      expect(classifyCutIn('Is that what it said?', reading, LONG)).toBe('words')
    })

    it("needs the content words in the reading's order: the reading's words reshuffled are words", () => {
      const reading = normalisedWords('so you can add the onions to the pan and stir')
      expect(classifyCutIn('Should I stir the onions in the pan?', reading, LONG)).toBe('words')
    })

    it("reads three of four content words in the reading's order as echo: 75% is enough", () => {
      const reading = normalisedWords('I noticed how white and well shaped his own hands were')
      expect(classifyCutIn('noticed white Tokyo shaped', reading, LONG)).toBe('echo')
    })

    it("reads two of three content words in the reading's order as words: under 75% is not echo", () => {
      const reading = normalisedWords('I noticed how white and well shaped his own hands were')
      expect(classifyCutIn('noticed white Tokyo', reading, LONG)).toBe('words')
    })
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
