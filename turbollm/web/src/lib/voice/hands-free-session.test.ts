import { describe, expect, it, vi } from 'vitest'
import { HandsFreeSession, type HandsFreeEvents } from './hands-free-session'
import type { MicSessionOptions } from './mic-session'
import { MicError } from './recorder'
import type { EchoProfile } from './echo-policy'
import type { BargeInProfile, VoiceAssets } from './vad/protocol'

const ASSETS: VoiceAssets = { sileroUrl: '/a/s.onnx', smartTurnUrl: '/a/t.onnx', ortWasmUrl: '/a/o.wasm', ortMjsUrl: '/a/o.mjs' }

class FakeWorker {
  posted: Array<{ message: { type: string } & Record<string, unknown>; transfer?: Transferable[] }> = []
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  terminate = vi.fn()
  postMessage(message: { type: string } & Record<string, unknown>, transfer?: Transferable[]) {
    this.posted.push({ message, transfer })
  }
  say(data: unknown) {
    this.onmessage?.({ data })
  }
  types() {
    return this.posted.map((p) => p.message.type)
  }
}

function fakeMic() {
  const analyser = { fftSize: 512 } as unknown as AnalyserNode
  const mic = { sampleRate: 48_000, analyser: () => analyser, close: vi.fn() }
  const opened: MicSessionOptions[] = []
  const openMic = vi.fn(async (opts: MicSessionOptions) => {
    opened.push(opts)
    return mic
  })
  return { mic, analyser, opened, openMic }
}

function recordingEvents() {
  const calls: Array<[string, ...unknown[]]> = []
  const events: HandsFreeEvents = {
    speechStart: (at) => calls.push(['speechStart', at]),
    turnEnd: (clip, speechMs) => calls.push(['turnEnd', clip, speechMs]),
    clipEmpty: () => calls.push(['clipEmpty']),
    degraded: (what) => calls.push(['degraded', what]),
    failure: (e) => calls.push(['failure', e]),
  }
  return { calls, events }
}

async function started(opts: { patienceMs?: number } = {}) {
  const worker = new FakeWorker()
  const microphone = fakeMic()
  const { calls, events } = recordingEvents()
  const session = new HandsFreeSession(events, {
    createWorker: () => worker as unknown as Worker,
    openMic: microphone.openMic,
    assets: ASSETS,
    patienceMs: opts.patienceMs,
  })
  await session.start()
  return { session, worker, microphone, calls }
}

/** A WAV of [samples] 16 kHz samples, as the worker sends it. */
const wav = (samples: number) => new ArrayBuffer(44 + samples * 2)

describe('HandsFreeSession.start', () => {
  it('opens the microphone once and posts init with the assets, the device rate and the patience', async () => {
    const { worker, microphone } = await started({ patienceMs: 4500 })

    expect(microphone.openMic).toHaveBeenCalledTimes(1)
    expect(worker.posted[0].message).toEqual({ type: 'init', assets: ASSETS, sampleRate: 48_000, patienceMs: 4500 })
  })

  it('hands the worker the other end of the port the microphone sends its blocks to', async () => {
    const { worker, microphone } = await started()

    const [transferred] = worker.posted[0].transfer as MessagePort[]
    expect(transferred).toBeDefined()
    expect(transferred).not.toBe(microphone.opened[0].onFrames)
  })

  it('waits 3000 ms of patience by default', async () => {
    const { worker } = await started()

    expect(worker.posted[0].message.patienceMs).toBe(3000)
  })

  it('reports a denied microphone as a failure and lets the worker go', async () => {
    const worker = new FakeWorker()
    const { calls, events } = recordingEvents()
    const denied = new MicError('denied', 'no')
    const session = new HandsFreeSession(events, {
      createWorker: () => worker as unknown as Worker,
      openMic: async () => { throw denied },
      assets: ASSETS,
    })

    await session.start()

    expect(calls).toEqual([['failure', denied]])
    expect(worker.terminate).toHaveBeenCalled()
  })

  it('reports a worker that cannot be created as degraded, without opening the microphone', async () => {
    const microphone = fakeMic()
    const { calls, events } = recordingEvents()
    const session = new HandsFreeSession(events, {
      createWorker: () => { throw new Error('CSP') },
      openMic: microphone.openMic,
      assets: ASSETS,
    })

    await session.start()

    expect(calls).toEqual([['degraded', 'worker']])
    expect(microphone.openMic).not.toHaveBeenCalled()
  })
})

describe('HandsFreeSession: worker messages', () => {
  it('passes speech-start, turn-end (as a WAV clip) and clip-empty to the events', async () => {
    const { worker, calls } = await started()

    worker.say({ type: 'speech-start', at: 640 })
    worker.say({ type: 'turn-end', clip: wav(16_000), speechMs: 900, at: 2000 })
    worker.say({ type: 'clip-empty' })

    expect(calls[0]).toEqual(['speechStart', 640])
    const [, clip, speechMs] = calls[1] as [string, { blob: Blob; durationMs: number }, number]
    expect([clip.blob.type, clip.blob.size, clip.durationMs, speechMs]).toEqual(['audio/wav', 44 + 32_000, 1000, 900])
    expect(calls[2]).toEqual(['clipEmpty'])
  })

  it('ignores messages it does not recognise', async () => {
    const { worker, calls } = await started()

    worker.say({ type: 'barge-in' })
    worker.say('hello')
    worker.say({ type: 'turn-end', clip: 'not audio', speechMs: 1, at: 1 })

    expect(calls).toEqual([])
  })

  it('tracks which detector and turn rule are running from ready and degraded', async () => {
    const { session, worker, calls } = await started()

    worker.say({ type: 'ready', vad: 'silero', turn: 'smart-turn' })
    expect(session.health()).toEqual({ vad: 'silero', turn: 'smart-turn', bargeIn: true })

    worker.say({ type: 'degraded', what: 'turn-model' })
    expect(session.health()).toEqual({ vad: 'silero', turn: 'silence', bargeIn: true })
    expect(calls).toEqual([['degraded', 'turn-model']])
  })

  it('reports a worker that fails to run as degraded and closes the microphone', async () => {
    const { worker, microphone, calls } = await started()

    worker.onerror?.(new Event('error'))

    expect(calls).toEqual([['degraded', 'worker']])
    expect(microphone.mic.close).toHaveBeenCalled()
  })
})

describe('HandsFreeSession: commands', () => {
  it('forwards gate, commit, discard, resumeCapture, ownTurn, continueTurn and forceTurnEnd to the worker', async () => {
    const { session, worker } = await started()

    session.setGate('closed')
    session.commit()
    session.discard()
    session.resumeCapture()
    session.ownTurn()
    session.continueTurn()
    session.forceTurnEnd()

    expect(worker.posted.slice(1).map((p) => p.message)).toEqual([
      { type: 'gate', gate: 'closed' },
      { type: 'commit' },
      { type: 'discard' },
      { type: 'resumeCapture' },
      { type: 'ownTurn' },
      { type: 'continueTurn' },
      { type: 'forceTurnEnd' },
    ])
  })

  it('exposes the microphone analyser while running', async () => {
    const { session, microphone } = await started()

    expect(session.level()).toBe(microphone.analyser)
  })

  it('stop() closes the microphone, disposes and terminates the worker, and is safe twice', async () => {
    const { session, worker, microphone } = await started()

    session.stop()
    session.stop()

    expect(microphone.mic.close).toHaveBeenCalledTimes(1)
    expect(worker.types()).toEqual(['init', 'dispose'])
    expect(worker.terminate).toHaveBeenCalledTimes(1)
    expect(session.level()).toBeNull()
  })

  it('a stop during start lets go of the microphone as soon as it opens', async () => {
    const worker = new FakeWorker()
    const microphone = fakeMic()
    const { events } = recordingEvents()
    const session = new HandsFreeSession(events, {
      createWorker: () => worker as unknown as Worker,
      openMic: microphone.openMic,
      assets: ASSETS,
    })

    const starting = session.start()
    session.stop()
    await starting

    expect(microphone.mic.close).toHaveBeenCalled()
    expect(worker.types()).not.toContain('init')
  })
})

// Review P2 C-4: a module worker that cannot load reports by an `error` event, not a throw, and a stale page's lazy
// assets chunk can fail to import. Both must end in fallback 3 with the microphone closed.
describe('HandsFreeSession: a worker that fails the way browsers fail', () => {
  it('hears an error that arrives while the microphone is still opening, and closes the mic when it opens', async () => {
    const worker = new FakeWorker()
    const microphone = fakeMic()
    let openNow!: () => void
    const { calls, events } = recordingEvents()
    const session = new HandsFreeSession(events, {
      createWorker: () => worker as unknown as Worker,
      openMic: (opts) => new Promise((resolve) => { openNow = () => resolve(microphone.openMic(opts)) }),
      assets: ASSETS,
    })

    const starting = session.start()
    worker.onerror?.(new Event('error'))
    openNow()
    await starting

    expect(calls).toEqual([['degraded', 'worker']])
    expect(microphone.mic.close).toHaveBeenCalled()
    expect(worker.types()).not.toContain('init')
  })

  it('closes the mic and falls back when the asset URLs cannot be loaded', async () => {
    const worker = new FakeWorker()
    const microphone = fakeMic()
    const { calls, events } = recordingEvents()
    const session = new HandsFreeSession(events, {
      createWorker: () => worker as unknown as Worker,
      openMic: microphone.openMic,
      loadAssets: async () => { throw new Error('Failed to fetch dynamically imported module') },
    })

    await session.start()

    expect(calls).toEqual([['degraded', 'worker']])
    expect(microphone.mic.close).toHaveBeenCalled()
    expect(worker.types()).not.toContain('init')
  })
})

// Review P2 C-9: which detector and turn rule run is visible in the console (P2-L, H-06, E-08, E-09).
describe('HandsFreeSession: says what speech detection runs', () => {
  it('logs one line on ready and on each degradation', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      const { worker } = await started()

      worker.say({ type: 'ready', vad: 'silero', turn: 'smart-turn' })
      worker.say({ type: 'degraded', what: 'vad' })

      expect(info.mock.calls).toEqual([
        ['[voice] speech detection: vad=silero turn=smart-turn'],
        ['[voice] speech detection: vad=energy turn=smart-turn'],
      ])
    } finally {
      info.mockRestore()
    }
  })
})

// Plan P3b-6 (arch §2.8): the gate goes with the echo profile; the reading flag feeds the worker's echo floor.
describe('HandsFreeSession: barge-in', () => {
  const policy = (profile: EchoProfile): BargeInProfile =>
    ({ profile, outcome: profile === 'headphones' ? 'A' : 'B', marginDb: 9, duckMinMs: profile === 'headphones' ? 120 : 250 })

  async function withPolicy() {
    const worker = new FakeWorker()
    const microphone = fakeMic()
    const { events } = recordingEvents()
    const session = new HandsFreeSession(events, {
      createWorker: () => worker as unknown as Worker,
      openMic: microphone.openMic,
      assets: ASSETS,
      bargeInProfile: policy,
    })
    await session.start()
    return { session, worker }
  }

  it('sends the profile\'s barge-in rule before the barge-in gate', async () => {
    const { session, worker } = await withPolicy()

    session.setGate('barge-in', 'headphones')

    expect(worker.posted.slice(1).map((p) => p.message)).toEqual([
      { type: 'profile', profile: 'headphones', outcome: 'A', marginDb: 9, duckMinMs: 120 },
      { type: 'gate', gate: 'barge-in' },
    ])
  })

  it('sends the rule again only when the profile changes', async () => {
    const { session, worker } = await withPolicy()

    session.setGate('barge-in', 'speakers')
    session.setGate('open', 'speakers')
    session.setGate('barge-in', 'speakers')
    session.setGate('barge-in', 'headphones')

    expect(worker.types().slice(1)).toEqual(['profile', 'gate', 'gate', 'gate', 'profile', 'gate'])
  })

  it('without an echo policy, tells the worker never to start speech over a reply (outcome C)', async () => {
    const { session, worker } = await started()

    session.setGate('barge-in', 'speakers')

    expect(worker.posted[1].message).toMatchObject({ type: 'profile', profile: 'speakers', outcome: 'C' })
  })

  it('forwards whether a reply is being read', async () => {
    const { session, worker } = await started()

    session.reading(true)
    session.reading(false)

    expect(worker.posted.slice(1).map((p) => p.message)).toEqual([
      { type: 'reading', on: true },
      { type: 'reading', on: false },
    ])
  })

  it('health says barge-in can work only once the worker runs Silero', async () => {
    const { session, worker } = await started()
    expect(session.health().bargeIn).toBe(false)

    worker.say({ type: 'ready', vad: 'silero', turn: 'smart-turn' })
    expect(session.health()).toEqual({ vad: 'silero', turn: 'smart-turn', bargeIn: true })

    worker.say({ type: 'degraded', what: 'vad' })
    expect(session.health().bargeIn).toBe(false)
  })

  it('health says barge-in is off once the session stopped', async () => {
    const { session, worker } = await started()
    worker.say({ type: 'ready', vad: 'silero', turn: 'smart-turn' })

    session.stop()

    expect(session.health().bargeIn).toBe(false)
  })
})
