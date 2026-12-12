import { describe, expect, it } from 'vitest'
import { MAX_RECORDING_MS } from '../recorder'
import {
  FALLBACK_SILENCE_MS,
  PRE_ROLL_MS,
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
