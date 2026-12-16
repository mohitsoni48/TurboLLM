import { describe, expect, it } from 'vitest'
import { MAX_RECORDING_MS } from '../recorder'
import {
  FALLBACK_SILENCE_MS,
  HELD_REPLY_TURN_END_MS,
  PRE_ROLL_MS,
  EchoFloor,
  TurnDetector,
  VAD_STOP_MS,
  type TurnDetectorOptions,
  type TurnEvent,
} from './turn-detector'

/** One Silero frame: 512 samples at 16 kHz. */
const FRAME_MS = 32
const SPEECH = 0.9
const SILENCE = 0.05

function harness(opts: Partial<TurnDetectorOptions> = {}) {
  const events: TurnEvent[] = []
  const detector = new TurnDetector({ onEvent: (e) => events.push(e), ...opts })
  let clock = 0
  const feed = (prob: number, ms: number) => {
    for (let fed = 0; fed < ms; fed += FRAME_MS) {
      clock += FRAME_MS
      detector.push({ prob, rms: 0.1, at: clock })
    }
  }
  const types = () => events.map((e) => e.type)
  const turnEnd = () => events.find((e): e is Extract<TurnEvent, { type: 'turn-end' }> => e.type === 'turn-end')
  return { detector, events, feed, types, turnEnd, now: () => clock }
}

/** A turn model whose answers the test hands out by hand. */
function manualTurnModel() {
  const pending: Array<{ resolve: (p: number) => void; reject: (e: Error) => void }> = []
  const askTurn = () => new Promise<number>((resolve, reject) => pending.push({ resolve, reject }))
  return { askTurn, pending }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('TurnDetector: speech start', () => {
  it('never starts on noise below the speech threshold', () => {
    const { feed, events } = harness()

    feed(0.45, 3000)

    expect(events).toEqual([])
  })

  it('does not start on a run shorter than startMs', () => {
    const { feed, events } = harness()

    feed(SPEECH, 224)
    feed(SILENCE, 500)

    expect(events).toEqual([])
  })

  it('starts once a run reaches startMs, dating the start to the run and the clip to the pre-roll before it', () => {
    const { feed, events } = harness()

    feed(SILENCE, 640)
    feed(SPEECH, 256)

    expect(events).toEqual([{ type: 'speech-start', at: 640, clipFrom: 640 - PRE_ROLL_MS }])
  })

  it('keeps a run going through frames between the two thresholds (hysteresis)', () => {
    const { feed, types } = harness()

    feed(SPEECH, 128)
    feed(0.4, 128)

    expect(types()).toEqual(['speech-start'])
  })

  it('never dates the clip before the first sample', () => {
    const { feed, events } = harness()

    feed(SPEECH, 256)

    expect(events[0]).toEqual({ type: 'speech-start', at: 0, clipFrom: 0 })
  })
})

describe('TurnDetector: end of turn with a turn model', () => {
  it('does not end, nor ask the model, on a dip shorter than VAD_STOP_MS', async () => {
    const model = manualTurnModel()
    const { feed, types } = harness({ askTurn: model.askTurn })

    feed(SPEECH, 512)
    feed(SILENCE, VAD_STOP_MS - FRAME_MS)
    feed(SPEECH, 512)
    await flush()

    expect(model.pending).toHaveLength(0)
    expect(types()).toEqual(['speech-start'])
  })

  it('asks once per pause and ends the turn when the model says complete', async () => {
    const model = manualTurnModel()
    const { feed, turnEnd, now } = harness({ askTurn: model.askTurn })

    feed(SPEECH, 1024)
    feed(SILENCE, 320)
    model.pending[0].resolve(0.7)
    await flush()

    expect(model.pending).toHaveLength(1)
    expect(turnEnd()).toEqual({ type: 'turn-end', at: now(), speechMs: 1024, reason: 'turn-model' })
  })

  it('waits on an incomplete answer, then ends at patienceMs of silence', async () => {
    const model = manualTurnModel()
    const { feed, turnEnd, events } = harness({ askTurn: model.askTurn, patienceMs: 3000 })

    feed(SPEECH, 1024)
    feed(SILENCE, 320)
    model.pending[0].resolve(0.2)
    await flush()
    feed(SILENCE, 3000 - 320 - FRAME_MS)
    expect(events.map((e) => e.type)).toEqual(['speech-start'])

    feed(SILENCE, FRAME_MS)
    expect(turnEnd()).toMatchObject({ reason: 'patience', at: 1024 + 3008 })
  })

  it('asks again on a second pause', async () => {
    const model = manualTurnModel()
    const { feed } = harness({ askTurn: model.askTurn })

    feed(SPEECH, 1024)
    feed(SILENCE, 320)
    model.pending[0].resolve(0.1)
    await flush()
    feed(SPEECH, 512)
    feed(SILENCE, 320)

    expect(model.pending).toHaveLength(2)
  })

  it('ignores a complete answer that arrives after speech resumed', async () => {
    const model = manualTurnModel()
    const { feed, types } = harness({ askTurn: model.askTurn })

    feed(SPEECH, 1024)
    feed(SILENCE, 320)
    feed(SPEECH, 256)
    model.pending[0].resolve(0.95)
    await flush()

    expect(types()).toEqual(['speech-start'])
  })

  it('falls back to the silence rule, and says so, when the turn model fails', async () => {
    const model = manualTurnModel()
    const { feed, types, turnEnd } = harness({ askTurn: model.askTurn })

    feed(SPEECH, 1024)
    feed(SILENCE, 224)
    model.pending[0].reject(new Error('session failed'))
    await flush()
    feed(SILENCE, VAD_STOP_MS + FALLBACK_SILENCE_MS)

    expect(types()).toEqual(['speech-start', 'turn-model-failed', 'turn-end'])
    expect(turnEnd()).toMatchObject({ reason: 'silence' })
  })
})

describe('TurnDetector: end of turn while a reply is held for the user (e2e F-C)', () => {
  const SHORT_SILENCE_MS = VAD_STOP_MS + HELD_REPLY_TURN_END_MS

  it('ends on a short silence without asking the turn model or waiting the patience', () => {
    const model = manualTurnModel()
    const { detector, feed, turnEnd, events } = harness({ askTurn: model.askTurn, patienceMs: 3000 })
    detector.setEndRule('short-silence')

    feed(SPEECH, 512)
    feed(SILENCE, SHORT_SILENCE_MS - FRAME_MS)
    expect(events.map((e) => e.type)).toEqual(['speech-start'])

    feed(SILENCE, FRAME_MS)
    expect(turnEnd()).toMatchObject({ reason: 'short-silence', speechMs: 512 })
    expect(model.pending).toHaveLength(0)
  })

  it('puts pauses to the turn model again once the reply is no longer held', () => {
    const model = manualTurnModel()
    const { detector, feed, turnEnd } = harness({ askTurn: model.askTurn, patienceMs: 3000 })
    detector.setEndRule('short-silence')
    detector.setEndRule('judged')

    feed(SPEECH, 512)
    feed(SILENCE, SHORT_SILENCE_MS + FRAME_MS)

    expect(model.pending).toHaveLength(1)
    expect(turnEnd()).toBeUndefined()
  })
})

describe('TurnDetector: a short end taken back, its words the user\'s turn (review CR-2)', () => {
  const SHORT_SILENCE_MS = VAD_STOP_MS + HELD_REPLY_TURN_END_MS
  const turnEnds = (events: TurnEvent[]) => events.filter((e) => e.type === 'turn-end')

  function endedShort(opts: Partial<TurnDetectorOptions>) {
    const h = harness(opts)
    h.detector.setEndRule('short-silence')
    h.feed(SPEECH, 512)
    h.feed(SILENCE, SHORT_SILENCE_MS)
    expect(turnEnds(h.events)).toHaveLength(1)
    h.detector.setEndRule('judged')
    return h
  }

  it('goes on from the pause it ended in, judged: the patience counts from where the voice stopped', async () => {
    const model = manualTurnModel()
    const { detector, feed, events, now } = endedShort({ askTurn: model.askTurn, patienceMs: 3000 })

    expect(detector.resumeEndedUtterance()).toBe(true)
    feed(SILENCE, FRAME_MS)
    expect(model.pending).toHaveLength(1)
    model.pending[0].resolve(0.2)
    await flush()
    const silenceSoFar = now() - 512
    feed(SILENCE, 3000 - silenceSoFar - FRAME_MS)
    expect(turnEnds(events)).toHaveLength(1)

    feed(SILENCE, 2 * FRAME_MS)
    const [, end] = turnEnds(events)
    expect(end).toMatchObject({ reason: 'patience', speechMs: 512 })
    expect((end as { at: number }).at - 512).toBeLessThanOrEqual(3000 + FRAME_MS)
  })

  it('speech after it grows the same utterance, with no new speech start, its speech counted whole', async () => {
    const model = manualTurnModel()
    const { detector, feed, events, types } = endedShort({ askTurn: model.askTurn, patienceMs: 3000 })

    detector.resumeEndedUtterance()
    feed(SPEECH, 512)
    feed(SILENCE, 320)
    model.pending.at(-1)?.resolve(0.9)
    await flush()

    expect(types()).toEqual(['speech-start', 'turn-end', 'turn-end'])
    expect(turnEnds(events)[1]).toMatchObject({ reason: 'turn-model', speechMs: 1024 })
  })

  it('has nothing to take back after a reset, or once new speech has started', () => {
    const reset = endedShort({})
    reset.detector.reset()
    expect(reset.detector.resumeEndedUtterance()).toBe(false)

    const spokeAgain = endedShort({})
    spokeAgain.feed(SPEECH, 256)
    expect(spokeAgain.detector.resumeEndedUtterance()).toBe(false)
  })
})

describe('TurnDetector: end of turn without a turn model', () => {
  it('ends at VAD_STOP_MS + FALLBACK_SILENCE_MS of silence', () => {
    const { feed, types, turnEnd } = harness()

    feed(SPEECH, 1024)
    feed(SILENCE, VAD_STOP_MS + FALLBACK_SILENCE_MS - FRAME_MS * 2)
    expect(types()).toEqual(['speech-start'])

    feed(SILENCE, FRAME_MS * 2)
    expect(turnEnd()).toMatchObject({ reason: 'silence', speechMs: 1024 })
  })

  it('ends an utterance that reaches the longest a recording may be', () => {
    const { feed, turnEnd } = harness()

    feed(SPEECH, MAX_RECORDING_MS)

    expect(turnEnd()).toMatchObject({ reason: 'max-length', at: MAX_RECORDING_MS })
  })
})

describe('TurnDetector: a longer silence rule', () => {
  it('ends after fallbackSilenceMs of silence when it is given one', () => {
    const { feed, types } = harness({ fallbackSilenceMs: 2400 })

    feed(SPEECH, 1024)
    feed(SILENCE, 2400 - FRAME_MS)
    expect(types()).toEqual(['speech-start'])

    feed(SILENCE, FRAME_MS)
    expect(types()).toEqual(['speech-start', 'turn-end'])
  })
})

describe('TurnDetector: after a turn', () => {
  it('listens for the next speech start once a turn has ended', () => {
    const { feed, types } = harness()

    feed(SPEECH, 1024)
    feed(SILENCE, 1024)
    feed(SPEECH, 256)

    expect(types()).toEqual(['speech-start', 'turn-end', 'speech-start'])
  })

  it('reset() drops the utterance in progress and ignores a pending answer', async () => {
    const model = manualTurnModel()
    const { feed, detector, types } = harness({ askTurn: model.askTurn })

    feed(SPEECH, 1024)
    feed(SILENCE, 320)
    detector.reset()
    model.pending[0].resolve(0.9)
    await flush()
    feed(SILENCE, 5000)

    expect(types()).toEqual(['speech-start'])
  })
})

// Plan P3b-5 (arch §1.5, §2.3): over a reply being read, speech starts by the barge-in rule.
describe('TurnDetector: the start rule over a reply', () => {
  const ECHO = 0.05
  const VOICE = 0.3
  const MARGIN_DB = 9

  function ruled() {
    const events: TurnEvent[] = []
    const detector = new TurnDetector({ onEvent: (e) => events.push(e) })
    let clock = 0
    const feed = (prob: number, rms: number, ms: number) => {
      for (let fed = 0; fed < ms; fed += FRAME_MS) {
        clock += FRAME_MS
        detector.push({ prob, rms, at: clock })
      }
    }
    const starts = () => events.filter((e) => e.type === 'speech-start')
    return { detector, feed, starts }
  }

  it('never starts speech under the never rule', () => {
    const { detector, feed, starts } = ruled()
    detector.setStartRule('never')

    feed(SPEECH, VOICE, 2000)

    expect(starts()).toEqual([])
  })

  it('starts after the rule\'s startMs', () => {
    const short = ruled()
    short.detector.setStartRule({ startMs: 120 })
    short.feed(SPEECH, VOICE, 160)

    const usual = ruled()
    usual.feed(SPEECH, VOICE, 160)

    expect(short.starts()).toHaveLength(1)
    expect(usual.starts()).toEqual([])
  })

  it('with an echo gate, counts only frames the margin above the echo floor', () => {
    const { detector, feed, starts } = ruled()
    const floor = new EchoFloor()
    for (let i = 0; i < 20; i++) floor.hear(ECHO)
    detector.setStartRule({ startMs: 250, echoGate: { floor, marginDb: MARGIN_DB } })

    feed(SPEECH, ECHO * 2, 1000) // 6 dB over the echo: under the 9 dB margin
    expect(starts()).toEqual([])

    feed(SPEECH, VOICE, 320) // 15.6 dB over it
    expect(starts()).toHaveLength(1)
  })
})

describe('EchoFloor', () => {
  it('lets every frame through before it has heard the reading', () => {
    expect(new EchoFloor().passes(0.001, 9)).toBe(true)
  })

  it('is the median of the levels heard, so a few loud frames do not raise it', () => {
    const floor = new EchoFloor()
    for (let i = 0; i < 9; i++) floor.hear(0.05)
    for (let i = 0; i < 4; i++) floor.hear(0.9)

    expect(floor.passes(0.05 * 2.9, 9)).toBe(true)
    expect(floor.passes(0.05 * 2.7, 9)).toBe(false)
  })

  it('keeps only the latest window of levels', () => {
    const floor = new EchoFloor(4)
    for (let i = 0; i < 4; i++) floor.hear(0.5)
    for (let i = 0; i < 4; i++) floor.hear(0.01)

    expect(floor.passes(0.03, 9)).toBe(true)
  })
})
