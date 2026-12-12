import { describe, expect, it } from 'vitest'
import type { FromWorker, ToWorker, VoiceAssets } from './protocol'
import { MAX_RECORDING_MS } from '../recorder'
import { PRE_ROLL_MS, VAD_STOP_MS, FALLBACK_SILENCE_MS, HELD_REPLY_TURN_END_MS } from './turn-detector'
import { SMART_TURN_MAX_MS, VoiceWorkerCore, type VoiceWorkerDeps } from './worker-core'

const RATE = 16_000
const FRAME = 512
const FRAME_MS = 32
const SPEECH = 0.9
const QUIET = 0
const WAV_HEADER = 44
const ASSETS: VoiceAssets = { sileroUrl: '/a/silero.onnx', smartTurnUrl: '/a/st.onnx', ortWasmUrl: '/a/o.wasm', ortMjsUrl: '/a/o.mjs' }

const samples = (ms: number) => (ms * RATE) / 1000
const macrotask = () => new Promise((resolve) => setTimeout(resolve, 0))

interface HarnessOptions {
  rate?: number
  vadFails?: boolean
  vadBreaksAfter?: number
  turnFails?: boolean
  turnAnswer?: number
  turnMs?: number
  patienceMs?: number
  /** What the page answers to a message the worker posts, as it does in the app. */
  answer?: (message: FromWorker) => ToWorker[]
}

/** The core with a fake Silero whose probability is the frame's first sample, and a fake Smart Turn. */
async function harness(opts: HarnessOptions = {}) {
  const posted: FromWorker[] = []
  const turnInputs: number[] = []
  let clock = 0
  let answerTo = (_message: FromWorker): void => {}
  const deps: VoiceWorkerDeps = {
    post: (message) => {
      posted.push(message)
      answerTo(message)
    },
    loadVad: async () => {
      if (opts.vadFails) throw new Error('no silero')
      let frames = 0
      return {
        speechProbability: async (frame) => {
          if (opts.vadBreaksAfter !== undefined && ++frames > opts.vadBreaksAfter) throw new Error('wasm trap')
          return frame[0]
        },
        reset: () => {},
      }
    },
    loadTurnModel: async () => {
      if (opts.turnFails) throw new Error('no smart turn')
      return {
        completeProbability: async (utterance) => {
          turnInputs.push(utterance.length)
          clock += opts.turnMs ?? 100
          return opts.turnAnswer ?? 0.8
        },
      }
    },
    now: () => clock,
  }
  const rate = opts.rate ?? RATE
  const core = new VoiceWorkerCore(deps)
  answerTo = (message) => { for (const reply of opts.answer?.(message) ?? []) core.handle(reply) }
  core.handle({ type: 'init', assets: ASSETS, sampleRate: rate, patienceMs: opts.patienceMs ?? 3000 })
  await macrotask()
  const blockSamples = (FRAME * rate) / RATE
  const feed = async (ms: number, value: number | ((i: number) => number)) => {
    for (let fed = 0; fed < ms; fed += FRAME_MS) {
      const block = Float32Array.from({ length: blockSamples }, (_, i) => (typeof value === 'number' ? value : value(i)))
      core.pushBlock(block)
      await macrotask()
    }
  }
  const ofType = <T extends FromWorker['type']>(type: T) =>
    posted.filter((m): m is Extract<FromWorker, { type: T }> => m.type === type)
  const types = () => posted.map((m) => m.type).filter((t) => t !== 'stats')
  return { core, posted, feed, ofType, types, turnInputs }
}

const wavSamples = (clip: ArrayBuffer) => (clip.byteLength - WAV_HEADER) / 2

describe('VoiceWorkerCore: start-up', () => {
  it('reports both models ready', async () => {
    const { posted } = await harness()

    expect(posted).toEqual([{ type: 'ready', vad: 'silero', turn: 'smart-turn' }])
  })

  it('degrades to the energy detector when Silero cannot load', async () => {
    const { posted } = await harness({ vadFails: true })

    expect(posted).toEqual([{ type: 'degraded', what: 'vad' }, { type: 'ready', vad: 'energy', turn: 'smart-turn' }])
  })

  it('degrades to the silence rule when Smart Turn cannot load', async () => {
    const { posted } = await harness({ turnFails: true })

    expect(posted).toEqual([{ type: 'degraded', what: 'turn-model' }, { type: 'ready', vad: 'silero', turn: 'silence' }])
  })
})

describe('VoiceWorkerCore: one turn', () => {
  it('reports speech-start once, dated to the start of the speech', async () => {
    const { feed, ofType } = await harness()

    await feed(640, QUIET)
    await feed(1024, SPEECH)

    expect(ofType('speech-start')).toEqual([{ type: 'speech-start', at: 640 }])
  })

  it('ends the turn on a complete answer with a WAV of pre-roll + speech + pause', async () => {
    const { feed, ofType } = await harness({ turnAnswer: 0.8 })

    await feed(640, QUIET)
    await feed(1024, SPEECH)
    await feed(VAD_STOP_MS + FRAME_MS, QUIET)

    const [end] = ofType('turn-end')
    expect(end).toMatchObject({ speechMs: 1024 })
    expect(wavSamples(end.clip)).toBe(samples(PRE_ROLL_MS + 1024 + 224))
  })

  it('posts stats after a turn ends', async () => {
    const { feed, ofType } = await harness()

    await feed(640, QUIET)
    await feed(1024, SPEECH)
    await feed(256, QUIET)

    expect(ofType('stats')).toHaveLength(1)
    expect(ofType('stats')[0].turnMs).toBe(100)
  })

  it('asks Smart Turn about the utterance so far', async () => {
    const { feed, turnInputs } = await harness()

    await feed(640, QUIET)
    await feed(1024, SPEECH)
    await feed(256, QUIET)

    expect(turnInputs).toEqual([samples(PRE_ROLL_MS + 1024 + 224)])
  })

  it('resamples a 48 kHz microphone to the 16 kHz timeline', async () => {
    const { feed, ofType } = await harness({ rate: 48_000 })

    await feed(640, QUIET)
    await feed(1024, SPEECH)

    expect(ofType('speech-start')).toEqual([{ type: 'speech-start', at: 640 }])
  })
})

describe('VoiceWorkerCore: the utterance buffer', () => {
  it('keeps growing one utterance after resumeCapture, so a second end sends both parts', async () => {
    const { core, feed, ofType } = await harness()
    await feed(640, QUIET)
    await feed(1024, SPEECH)
    await feed(256, QUIET)
    const first = wavSamples(ofType('turn-end')[0].clip)

    core.handle({ type: 'resumeCapture' })
    await feed(512, SPEECH)
    await feed(256, QUIET)

    const ends = ofType('turn-end')
    expect(ends).toHaveLength(2)
    expect(wavSamples(ends[1].clip)).toBe(first + samples(512 + 224))
    expect(ofType('speech-start')).toHaveLength(2)
  })

  it('starts afresh after discard', async () => {
    const { core, feed, ofType } = await harness()
    await feed(640, QUIET)
    await feed(1024, SPEECH)
    await feed(256, QUIET)

    core.handle({ type: 'discard' })
    await feed(640, QUIET)
    await feed(512, SPEECH)
    await feed(256, QUIET)

    expect(wavSamples(ofType('turn-end')[1].clip)).toBe(samples(PRE_ROLL_MS + 512 + 224))
  })

  it('starts afresh after commit', async () => {
    const { core, feed, ofType } = await harness()
    await feed(640, QUIET)
    await feed(1024, SPEECH)
    await feed(256, QUIET)

    core.handle({ type: 'commit' })
    await feed(640, QUIET)
    await feed(512, SPEECH)
    await feed(256, QUIET)

    expect(wavSamples(ofType('turn-end')[1].clip)).toBe(samples(PRE_ROLL_MS + 512 + 224))
  })

  it('forceTurnEnd sends what has been captured so far', async () => {
    const { core, feed, ofType } = await harness()
    await feed(640, QUIET)
    await feed(512, SPEECH)

    core.handle({ type: 'forceTurnEnd' })
    await macrotask()

    expect(wavSamples(ofType('turn-end')[0].clip)).toBe(samples(PRE_ROLL_MS + 512))
  })

  it('forceTurnEnd with nothing captured reports an empty clip', async () => {
    const { core, types } = await harness()

    core.handle({ type: 'forceTurnEnd' })
    await macrotask()

    expect(types()).toEqual(['ready', 'clip-empty'])
  })
})

describe('VoiceWorkerCore: dispose', () => {
  it('does nothing more once disposed', async () => {
    const { core, feed, types } = await harness()

    core.handle({ type: 'dispose' })
    await feed(640, QUIET)
    await feed(1024, SPEECH)
    await feed(256, QUIET)

    expect(types()).toEqual(['ready'])
  })
})

describe('VoiceWorkerCore: the gate', () => {
  it('hears nothing while the gate is closed', async () => {
    const { core, feed, types } = await harness()

    core.handle({ type: 'gate', gate: 'closed' })
    await feed(640, QUIET)
    await feed(1024, SPEECH)
    await feed(1024, QUIET)

    expect(types()).toEqual(['ready'])
  })

  it('hears again once the gate opens', async () => {
    const { core, feed, ofType } = await harness()
    core.handle({ type: 'gate', gate: 'closed' })
    await feed(512, SPEECH)

    core.handle({ type: 'gate', gate: 'open' })
    await feed(640, QUIET)
    await feed(512, SPEECH)

    expect(ofType('speech-start')).toHaveLength(1)
  })
})

describe('VoiceWorkerCore: fallbacks', () => {
  /** Speech-like loudness for the energy detector: a 220 Hz tone that rises and falls four times a second. */
  const syllables = (offset: number) => (i: number) => {
    const t = (offset + i) / RATE
    return 0.3 * (0.05 + 0.95 * Math.abs(Math.sin(Math.PI * 4 * t))) * Math.sin(2 * Math.PI * 220 * t)
  }

  it('still ends turns on the energy path when Silero is unavailable', async () => {
    const { feed, types } = await harness({ vadFails: true, turnFails: true, patienceMs: 1000 })

    await feed(320, (i) => 0.001 * Math.sin(i))
    for (let ms = 0; ms < 1200; ms += FRAME_MS) await feed(FRAME_MS, syllables(samples(ms)))
    await feed(2000, (i) => 0.001 * Math.sin(i))

    expect(types()).toEqual(['degraded', 'degraded', 'ready', 'speech-start', 'turn-end'])
  })

  it('switches to the energy detector, once, when Silero breaks mid-conversation', async () => {
    const { feed, ofType } = await harness({ vadBreaksAfter: 5 })

    await feed(640, QUIET)
    await feed(640, QUIET)

    expect(ofType('degraded')).toEqual([{ type: 'degraded', what: 'vad' }])
  })

  it('drops a slow Smart Turn after three answers and ends turns on silence', async () => {
    const { feed, ofType, turnInputs } = await harness({ turnMs: SMART_TURN_MAX_MS + 100 })
    for (let turn = 0; turn < 3; turn++) {
      await feed(640, QUIET)
      await feed(512, SPEECH)
      await feed(256, QUIET)
    }

    await feed(640, QUIET)
    await feed(512, SPEECH)
    await feed(VAD_STOP_MS + FALLBACK_SILENCE_MS + FRAME_MS, QUIET)

    expect(ofType('degraded')).toEqual([{ type: 'degraded', what: 'turn-model' }])
    expect(turnInputs).toHaveLength(3)
    expect(ofType('turn-end')).toHaveLength(4)
  })

  it('keeps a Smart Turn that answers in time', async () => {
    const { feed, ofType, turnInputs } = await harness({ turnMs: SMART_TURN_MAX_MS - 100 })
    for (let turn = 0; turn < 4; turn++) {
      await feed(640, QUIET)
      await feed(512, SPEECH)
      await feed(256, QUIET)
    }

    expect(ofType('degraded')).toEqual([])
    expect(turnInputs).toHaveLength(4)
  })
})

// Review P2 C-11: a resumed utterance counts toward the clip limit as a whole (E-19, ADR-485 clip limits).
describe('VoiceWorkerCore: the longest clip', () => {
  it('ends the turn when the whole utterance, resumed or not, reaches MAX_RECORDING_MS', async () => {
    const { core, ofType } = await harness()
    const second = async (value: number) => {
      core.pushBlock(new Float32Array(RATE).fill(value))
      await macrotask()
    }
    for (let s = 0; s < 1; s++) await second(QUIET)
    for (let s = 0; s < 290; s++) await second(SPEECH)
    await second(QUIET) // a pause Smart Turn calls complete: the first end
    expect(ofType('turn-end')).toHaveLength(1)

    core.handle({ type: 'resumeCapture' })
    for (let s = 0; s < 15; s++) await second(SPEECH)

    const ends = ofType('turn-end')
    expect(ends).toHaveLength(2)
    expect(wavSamples(ends[1].clip)).toBeGreaterThanOrEqual(samples(MAX_RECORDING_MS))
    expect(wavSamples(ends[1].clip)).toBeLessThan(samples(MAX_RECORDING_MS) + FRAME)
  })
})

// Review P2 C-12: in the energy fallback, a steady noise that starts after a turn ended is taken back without
// taking the finished turn with it.
describe('VoiceWorkerCore: a retraction after a resume', () => {
  const syllables = (offset: number) => (i: number) => {
    const t = (offset + i) / RATE
    return 0.3 * (0.05 + 0.95 * Math.abs(Math.sin(Math.PI * 4 * t))) * Math.sin(2 * Math.PI * 220 * t)
  }
  const fan = () => {
    let s = 2
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0
      return (s / 0x100000000 - 0.5) * 0.1
    }
  }

  it('keeps the turn that already ended and sends it again, never an empty clip', async () => {
    const { core, feed, ofType, types } = await harness({ vadFails: true, turnFails: true, patienceMs: 1000 })
    await feed(320, (i) => 0.001 * Math.sin(i))
    for (let ms = 0; ms < 1200; ms += FRAME_MS) await feed(FRAME_MS, syllables(samples(ms)))
    await feed(2000, (i) => 0.001 * Math.sin(i))
    const [first] = ofType('turn-end')
    const kept = wavSamples(first.clip)

    core.handle({ type: 'resumeCapture' })
    const noise = fan()
    await feed(1000, () => noise())

    const ends = ofType('turn-end')
    expect(types()).not.toContain('clip-empty')
    expect(ends.length).toBeGreaterThanOrEqual(2)
    expect(wavSamples(ends[ends.length - 1].clip)).toBe(kept)
  })
})


// Founder ruling on X-8 (2026-12-12): with the energy detector, the silence that ends a turn is the patience setting,
// never under 1,600 ms (arch §2.12).
describe('VoiceWorkerCore: the energy path waits as long as the patience setting', () => {
  const syllables = (offset: number) => (i: number) => {
    const t = (offset + i) / RATE
    return 0.3 * (0.05 + 0.95 * Math.abs(Math.sin(Math.PI * 4 * t))) * Math.sin(2 * Math.PI * 220 * t)
  }
  const SPEECH_ENDS_AT = 320 + 1216

  async function silenceBeforeTheEnd(patienceMs: number) {
    const { feed, ofType } = await harness({ vadFails: true, turnFails: true, patienceMs })
    await feed(320, (i) => 0.001 * Math.sin(i))
    for (let ms = 0; ms < 1216; ms += FRAME_MS) await feed(FRAME_MS, syllables(samples(ms)))
    await feed(5000, (i) => 0.001 * Math.sin(i))
    const [end] = ofType('turn-end')
    return end.at - SPEECH_ENDS_AT
  }

  it('ends a turn after the patience, when it is above the floor', async () => {
    const waited = await silenceBeforeTheEnd(3500)

    expect(waited).toBeGreaterThanOrEqual(3500 - 100)
    expect(waited).toBeLessThanOrEqual(3500 + 100)
  })

  it('never ends a turn sooner than 1,600 ms of silence, whatever the patience', async () => {
    const waited = await silenceBeforeTheEnd(1000)

    expect(waited).toBeGreaterThanOrEqual(1600 - 100)
    expect(waited).toBeLessThanOrEqual(1600 + 100)
  })
})

// Plan P3b-5 (arch §1.5, §2.3): with the gate at barge-in, speech over a reply starts by the profile's rule.
describe('VoiceWorkerCore: barge-in over a reply', () => {
  const ECHO = 0.05
  const VOICE = 0.3
  /** A frame whose fake-Silero probability is [prob] and whose level is about [level]. */
  const at = (prob: number, level: number) => (i: number) => (i === 0 ? prob : level)
  const profile = (outcome: 'A' | 'B' | 'C', duckMinMs = 250): ToWorker =>
    ({ type: 'profile', profile: 'speakers', outcome, marginDb: 9, duckMinMs })

  async function overReply(outcome: 'A' | 'B' | 'C', duckMinMs = 250, opts: HarnessOptions = {}) {
    const h = await harness(opts)
    h.core.handle(profile(outcome, duckMinMs))
    h.core.handle({ type: 'gate', gate: 'barge-in' })
    return h
  }

  it('outcome A: speech starts once it has lasted duckMinMs', async () => {
    const { feed, ofType } = await overReply('A', 120)

    await feed(640, QUIET)
    await feed(160, SPEECH)

    expect(ofType('speech-start')).toHaveLength(1)
  })

  it('outcome A: speech shorter than duckMinMs starts nothing', async () => {
    const { feed, ofType } = await overReply('A', 250)

    await feed(640, QUIET)
    await feed(160, SPEECH)
    await feed(640, QUIET)

    expect(ofType('speech-start')).toEqual([])
  })

  it('outcome C: speech never starts', async () => {
    const { feed, ofType } = await overReply('C')

    await feed(640, QUIET)
    await feed(2000, SPEECH)

    expect(ofType('speech-start')).toEqual([])
  })

  it('before any profile, speech never starts', async () => {
    const { core, feed, ofType } = await harness()
    core.handle({ type: 'gate', gate: 'barge-in' })

    await feed(640, QUIET)
    await feed(2000, SPEECH)

    expect(ofType('speech-start')).toEqual([])
  })

  it('on the energy detector, speech never starts', async () => {
    const { feed, ofType } = await overReply('A', 120, { vadFails: true })

    await feed(320, (i) => 0.001 * Math.sin(i))
    await feed(2000, (i) => 0.3 * Math.sin((2 * Math.PI * 220 * i) / RATE))

    expect(ofType('speech-start')).toEqual([])
  })

  it('outcome B: the reply\'s echo starts nothing; a voice the margin above it does', async () => {
    const { core, feed, ofType } = await overReply('B')
    core.handle({ type: 'reading', on: true })

    await feed(1000, at(SPEECH, ECHO))
    expect(ofType('speech-start')).toEqual([])

    await feed(320, at(SPEECH, VOICE))
    expect(ofType('speech-start')).toHaveLength(1)
  })

  it('outcome B: the echo floor learns only while the reading is flagged', async () => {
    const learning = await overReply('B')
    learning.core.handle({ type: 'reading', on: true })
    await learning.feed(1000, at(QUIET, VOICE))
    learning.core.handle({ type: 'reading', on: false })
    await learning.feed(320, at(SPEECH, VOICE))

    const notLearning = await overReply('B')
    await notLearning.feed(1000, at(QUIET, VOICE))
    await notLearning.feed(320, at(SPEECH, VOICE))

    expect(learning.ofType('speech-start')).toEqual([])
    expect(notLearning.ofType('speech-start')).toHaveLength(1)
  })

  it('outcome B: the user\'s own speech, once captured, does not raise the floor', async () => {
    const { core, feed, ofType } = await overReply('B')
    core.handle({ type: 'reading', on: true })
    await feed(1000, at(SPEECH, ECHO))
    await feed(2000, at(SPEECH, VOICE))
    await feed(256, at(QUIET, ECHO))
    expect(ofType('turn-end')).toHaveLength(1)

    core.handle({ type: 'discard' })
    await feed(320, at(SPEECH, VOICE))

    expect(ofType('speech-start')).toHaveLength(2)
  })

  it('F-2: room silence during a tool call, with the reading off, leaves the floor at the echo', async () => {
    const { core, feed, ofType } = await overReply('B')
    core.handle({ type: 'reading', on: true })
    await feed(3000, at(QUIET, ECHO))
    core.handle({ type: 'reading', on: false })
    await feed(4000, QUIET)

    core.handle({ type: 'reading', on: true })
    await feed(1500, at(SPEECH, ECHO))

    expect(ofType('speech-start')).toEqual([])
  })

  it('back at the open gate, speech starts by the usual rule', async () => {
    const { core, feed, ofType } = await overReply('C')
    core.handle({ type: 'gate', gate: 'open' })

    await feed(640, QUIET)
    await feed(256, SPEECH)

    expect(ofType('speech-start')).toHaveLength(1)
  })
})

// Review P3b F-1: the page opens the gate in answer to the first speech start over a reply (the duck). The utterance
// under way goes on through that change and ends the usual way, so the held reply is never left held.
describe('VoiceWorkerCore: the gate opening over a reply keeps the utterance', () => {
  const ECHO = 0.05
  const VOICE = 0.3
  const at = (prob: number, level: number) => (i: number) => (i === 0 ? prob : level)
  const SILENCE_AFTER = 6000
  /** The page's answer to the duck: the gate opens to hear the user out, and the reading is held. */
  const duckOnSpeechStart = (message: FromWorker): ToWorker[] =>
    (message.type === 'speech-start' ? [{ type: 'gate', gate: 'open' }, { type: 'reading', on: false }] : [])

  async function overReply(profile: 'headphones' | 'speakers', outcome: 'A' | 'B', duckMinMs: number) {
    const h = await harness({ answer: duckOnSpeechStart })
    h.core.handle({ type: 'profile', profile, outcome, marginDb: 9, duckMinMs })
    h.core.handle({ type: 'gate', gate: 'barge-in' })
    return h
  }

  it('headphones, outcome A: a short cut-in starts once and ends its turn', async () => {
    const { feed, types } = await overReply('headphones', 'A', 120)

    await feed(640, QUIET)
    await feed(224, SPEECH)
    await feed(SILENCE_AFTER, QUIET)

    expect(types()).toEqual(['ready', 'speech-start', 'turn-end'])
  })

  it('speakers, outcome B: a short cut-in above the echo floor starts once and ends its turn', async () => {
    const { core, feed, types } = await overReply('speakers', 'B', 250)
    core.handle({ type: 'reading', on: true })

    await feed(1000, at(QUIET, ECHO))
    await feed(416, at(SPEECH, VOICE))
    await feed(SILENCE_AFTER, QUIET)

    expect(types()).toEqual(['ready', 'speech-start', 'turn-end'])
  })

  it('counts the speech of the turn from its first start', async () => {
    const { feed, ofType } = await overReply('headphones', 'A', 250)

    await feed(640, QUIET)
    await feed(1504, SPEECH)
    await feed(SILENCE_AFTER, QUIET)

    expect(ofType('speech-start')).toHaveLength(1)
    const [end] = ofType('turn-end')
    expect(Math.abs(end.speechMs - 1504)).toBeLessThanOrEqual(FRAME_MS)
  })

  describe('while the reply is held, the cut-in ends on a short silence (e2e F-C)', () => {
    const UNFINISHED = 0.1
    const PATIENCE = 3000
    const SHORT_SILENCE_MS = VAD_STOP_MS + HELD_REPLY_TURN_END_MS
    const CUT_IN_STARTS = 640
    const CUT_IN_MS = 416

    async function heldOverReply() {
      const h = await harness({ answer: duckOnSpeechStart, turnAnswer: UNFINISHED, patienceMs: PATIENCE })
      h.core.handle({ type: 'profile', profile: 'headphones', outcome: 'A', marginDb: 9, duckMinMs: 120 })
      h.core.handle({ type: 'gate', gate: 'barge-in' })
      return h
    }

    it('a "mm-hmm" Smart Turn finds unfinished ends without asking it or waiting the patience', async () => {
      const { feed, ofType, turnInputs } = await heldOverReply()

      await feed(CUT_IN_STARTS, QUIET)
      await feed(CUT_IN_MS, SPEECH)
      await feed(SHORT_SILENCE_MS + 2 * FRAME_MS, QUIET)

      const [end] = ofType('turn-end')
      expect(end).toBeDefined()
      expect(end.at - (CUT_IN_STARTS + CUT_IN_MS)).toBeLessThanOrEqual(SHORT_SILENCE_MS + FRAME_MS)
      expect(turnInputs).toEqual([])
    })

    it('speech again while the cut-in is judged ends on a short silence too, the clip holding both parts (E-1)', async () => {
      const { core, feed, ofType, turnInputs } = await heldOverReply()
      await feed(CUT_IN_STARTS, QUIET)
      await feed(CUT_IN_MS, SPEECH)
      await feed(SHORT_SILENCE_MS + 2 * FRAME_MS, QUIET)

      core.handle({ type: 'resumeCapture' })
      await feed(CUT_IN_MS, SPEECH)
      await feed(SHORT_SILENCE_MS + 2 * FRAME_MS, QUIET)

      const ends = ofType('turn-end')
      expect(ends).toHaveLength(2)
      expect(wavSamples(ends[1].clip)).toBeGreaterThan(wavSamples(ends[0].clip) + samples(CUT_IN_MS))
      expect(turnInputs).toEqual([])
    })

    it('once the cut-in is thrown away and the reading goes on, the next turn is judged as usual', async () => {
      const { core, feed, ofType, turnInputs } = await heldOverReply()
      await feed(CUT_IN_STARTS, QUIET)
      await feed(CUT_IN_MS, SPEECH)
      await feed(SHORT_SILENCE_MS + 2 * FRAME_MS, QUIET)
      core.handle({ type: 'discard' })
      core.handle({ type: 'gate', gate: 'barge-in' })
      core.handle({ type: 'gate', gate: 'open' })

      await feed(CUT_IN_STARTS, QUIET)
      await feed(CUT_IN_MS, SPEECH)
      await feed(SHORT_SILENCE_MS + 2 * FRAME_MS, QUIET)

      expect(ofType('turn-end')).toHaveLength(1)
      expect(turnInputs).toHaveLength(1)
    })

    describe('words heard before the short end go on as the user\'s own turn, judged and sent whole (review CR-2)', () => {
      const WAIT_UM_MS = 800
      const HESITATION_MS = 704
      const WHAT_ABOUT_TOKYO_MS = 1024
      const CUT_IN_FROM = CUT_IN_STARTS - PRE_ROLL_MS

      /** "Wait, um", then silence until the short end; the page then hears words in it and sends continueTurn. */
      async function waitUmEndedShort(turnAnswer = UNFINISHED, vadBreaksAfter?: number) {
        const h = await harness({ answer: duckOnSpeechStart, turnAnswer, patienceMs: PATIENCE, vadBreaksAfter })
        h.core.handle({ type: 'profile', profile: 'headphones', outcome: 'A', marginDb: 9, duckMinMs: 120 })
        h.core.handle({ type: 'gate', gate: 'barge-in' })
        await h.feed(CUT_IN_STARTS, QUIET)
        await h.feed(WAIT_UM_MS, SPEECH)
        await h.feed(SHORT_SILENCE_MS + FRAME_MS, QUIET)
        expect(h.ofType('turn-end')).toHaveLength(1)
        return h
      }

      it('a 700 ms hesitation then "what about Tokyo?" ends once more, judged, in one clip holding both parts', async () => {
        const { core, feed, ofType, turnInputs } = await waitUmEndedShort()

        core.handle({ type: 'continueTurn' })
        await feed(HESITATION_MS - SHORT_SILENCE_MS - FRAME_MS, QUIET)
        await feed(WHAT_ABOUT_TOKYO_MS, SPEECH)
        await feed(SHORT_SILENCE_MS + FRAME_MS, QUIET)
        expect(ofType('turn-end')).toHaveLength(1)

        await feed(PATIENCE, QUIET)
        const ends = ofType('turn-end')
        expect(ends).toHaveLength(2)
        expect(Math.abs(wavSamples(ends[1].clip) - samples(ends[1].at - CUT_IN_FROM))).toBeLessThanOrEqual(FRAME)
        expect(ends[1].speechMs).toBeGreaterThanOrEqual(WAIT_UM_MS + WHAT_ABOUT_TOKYO_MS - FRAME_MS)
        expect(turnInputs.length).toBeGreaterThan(0)
      })

      it('words said whole end on that same pause once Smart Turn finds them complete', async () => {
        const { core, feed, ofType } = await waitUmEndedShort(0.8)

        core.handle({ type: 'continueTurn' })
        await feed(2 * FRAME_MS, QUIET)

        const ends = ofType('turn-end')
        expect(ends).toHaveLength(2)
        expect(Math.abs(wavSamples(ends[1].clip) - samples(ends[1].at - CUT_IN_FROM))).toBeLessThanOrEqual(FRAME)
      })

      it('speech that started again before the page answered grows the same utterance, now judged', async () => {
        const { core, feed, ofType } = await waitUmEndedShort()
        await feed(WHAT_ABOUT_TOKYO_MS / 2, SPEECH)

        core.handle({ type: 'continueTurn' })
        await feed(WHAT_ABOUT_TOKYO_MS / 2, SPEECH)
        await feed(SHORT_SILENCE_MS + 3 * FRAME_MS, QUIET)
        expect(ofType('turn-end')).toHaveLength(1)

        await feed(PATIENCE, QUIET)
        const ends = ofType('turn-end')
        expect(ends).toHaveLength(2)
        expect(wavSamples(ends[1].clip)).toBeGreaterThan(wavSamples(ends[0].clip) + samples(WHAT_ABOUT_TOKYO_MS))
      })

      it('a detector rebuilt since the short end (Silero failed) cannot take it back: the clip so far is the turn', async () => {
        const framesToTheShortEnd = (CUT_IN_STARTS + WAIT_UM_MS + SHORT_SILENCE_MS + FRAME_MS) / FRAME_MS
        const { core, feed, ofType } = await waitUmEndedShort(UNFINISHED, framesToTheShortEnd)
        await feed(FRAME_MS, QUIET)

        core.handle({ type: 'continueTurn' })
        await macrotask()

        const ends = ofType('turn-end')
        expect(ends).toHaveLength(2)
        expect(wavSamples(ends[1].clip)).toBeGreaterThanOrEqual(wavSamples(ends[0].clip))
      })
    })

    describe('a tap that makes the cut-in the user\'s own turn ends it as judged again', () => {
      const MID_THOUGHT_PAUSE_MS = 600

      it('tapped while it is heard out: a 600 ms pause no longer ends it, Smart Turn and the patience do', async () => {
        const { core, feed, ofType, turnInputs } = await heldOverReply()
        await feed(CUT_IN_STARTS, QUIET)
        await feed(CUT_IN_MS, SPEECH)

        core.handle({ type: 'ownTurn' })
        await feed(MID_THOUGHT_PAUSE_MS, QUIET)
        expect(ofType('turn-end')).toEqual([])
        expect(turnInputs.length).toBeGreaterThan(0)

        await feed(PATIENCE, QUIET)
        expect(ofType('turn-end')).toHaveLength(1)
      })

      it('tapped while it is judged: the resumed turn grows past a 600 ms pause and ends as judged', async () => {
        const { core, feed, ofType, turnInputs } = await heldOverReply()
        await feed(CUT_IN_STARTS, QUIET)
        await feed(CUT_IN_MS, SPEECH)
        await feed(SHORT_SILENCE_MS + 2 * FRAME_MS, QUIET)
        expect(ofType('turn-end')).toHaveLength(1)

        core.handle({ type: 'resumeCapture' })
        core.handle({ type: 'ownTurn' })
        await feed(CUT_IN_MS, SPEECH)
        await feed(MID_THOUGHT_PAUSE_MS, QUIET)
        expect(ofType('turn-end')).toHaveLength(1)

        await feed(CUT_IN_MS, SPEECH)
        await feed(PATIENCE + SHORT_SILENCE_MS, QUIET)
        const ends = ofType('turn-end')
        expect(ends).toHaveLength(2)
        expect(wavSamples(ends[1].clip)).toBeGreaterThan(wavSamples(ends[0].clip) + samples(2 * CUT_IN_MS))
        expect(turnInputs.length).toBeGreaterThan(0)
      })
    })
  })

  it('a gate closing mid-utterance still drops it', async () => {
    const { core, feed, ofType } = await harness()
    core.handle({ type: 'profile', profile: 'headphones', outcome: 'A', marginDb: 9, duckMinMs: 120 })
    core.handle({ type: 'gate', gate: 'barge-in' })
    await feed(640, QUIET)
    await feed(224, SPEECH)
    expect(ofType('speech-start')).toHaveLength(1)

    core.handle({ type: 'gate', gate: 'closed' })
    await feed(320, SPEECH)
    core.handle({ type: 'gate', gate: 'open' })
    await feed(SILENCE_AFTER, QUIET)

    expect(ofType('turn-end')).toEqual([])
  })
})
