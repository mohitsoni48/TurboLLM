// StreamPlayer on a fake AudioContext and a fake clock: no browser audio, no wall-clock waits.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatFrame, Message } from '../chat-types'
import { pcm16ToFloat, StreamPlayer, type AudioContextLike } from './stream-player'

const RATE = 24_000
const CLIP_SECONDS = 1.5

class FakeSource {
  buffer: { duration: number } | null = null
  startAt: number | null = null
  stopped = false
  ended = false
  onended: (() => void) | null = null
  connect(): void {}
  start(when: number): void { this.startAt = when }
  stop(): void {
    this.stopped = true
    this.end()
  }
  end(): void {
    if (this.ended) return
    this.ended = true
    this.onended?.()
  }
  get endsAt(): number { return (this.startAt ?? 0) + (this.buffer?.duration ?? 0) }
}

class FakeContext implements AudioContextLike {
  currentTime = 0
  state: 'suspended' | 'running' | 'closed' | 'interrupted' = 'running'
  readonly destination = {}
  readonly sources: FakeSource[] = []
  resumes = 0
  closes = 0
  closeFails = false

  resume(): Promise<void> {
    this.resumes++
    this.state = 'running'
    return Promise.resolve()
  }
  close(): Promise<void> {
    this.closes++
    this.state = 'closed'
    return this.closeFails ? Promise.reject(new Error('close failed')) : Promise.resolve()
  }
  createBuffer(_channels: number, length: number, sampleRate: number) {
    const data = new Float32Array(length)
    return { getChannelData: () => data, duration: length / sampleRate }
  }
  createBufferSource(): FakeSource {
    const source = new FakeSource()
    this.sources.push(source)
    return source
  }
  decodeAudioData() {
    const length = CLIP_SECONDS * RATE
    return Promise.resolve({ duration: CLIP_SECONDS, sampleRate: RATE, length, getChannelData: () => new Float32Array(length) })
  }
  /** Moves the audio clock; every source that has played to its end fires onended, in order. */
  advanceTo(seconds: number): void {
    this.currentTime = seconds
    for (;;) {
      const due = this.started().filter((s) => !s.ended && s.endsAt <= seconds).sort((a, b) => a.endsAt - b.endsAt)[0]
      if (!due) return
      due.end()
    }
  }
  started(): FakeSource[] { return this.sources.filter((s) => s.startAt !== null) }
}

function pcmOf(ms: number): string {
  return btoa('\0'.repeat((ms * RATE / 1000) * 2))
}

function chunk(index: number, ms = 100, replyId = 'r1'): ChatFrame {
  return { event: 'audio_chunk', data: { replyId, index, sampleRate: RATE, pcm16: pcmOf(ms) } }
}

function audioEnd(chunks: number, totalMs: number, replyId = 'r1'): ChatFrame {
  return { event: 'audio_end', data: { replyId, chunks, samples: totalMs * RATE / 1000, sampleRate: RATE } }
}

function done(attachments: string[] = []): ChatFrame {
  return { event: 'done', data: { message: { id: 'r1', attachments } as unknown as Message } }
}

const failed: ChatFrame = { event: 'error', data: { code: 'engine_error', message: 'boom' } }

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

let ctx: FakeContext
let contextsMade: number
let clock: number
let fetchClip: ReturnType<typeof vi.fn<(attachment: string) => Promise<ArrayBuffer>>>
let onInterrupted: ReturnType<typeof vi.fn<(replyId: string, heardMs: number) => void>>
let player: StreamPlayer

function newPlayer(): StreamPlayer {
  return new StreamPlayer({
    createContext: () => { contextsMade++; return ctx },
    now: () => clock,
    fetchClip,
  })
}

/** Feed frames for chat c1, reply r1 (unless the frame says otherwise), each at the given clock time. */
function feed(...frames: Array<[number, ChatFrame]>): void {
  for (const [at, frame] of frames) {
    clock = at
    player.accept('c1', 'r1', frame)
  }
}

beforeEach(() => {
  ctx = new FakeContext()
  contextsMade = 0
  clock = 0
  fetchClip = vi.fn(async () => new ArrayBuffer(8))
  onInterrupted = vi.fn()
  player = newPlayer()
  player.unlock()
  player.arm('c1', onInterrupted)
})

describe('pcm16ToFloat', () => {
  it('reads little-endian signed 16-bit samples as int16 / 32768', () => {
    const bytes = String.fromCharCode(0x00, 0x40, 0x00, 0x80, 0xff, 0x7f)
    expect(Array.from(pcm16ToFloat(btoa(bytes)))).toEqual([0.5, -1, 32767 / 32768])
  })
})

describe('binding', () => {
  it('follows the first reply that sends a frame after arm and ignores any other reply or chat', () => {
    feed([0, chunk(0, 400)])
    player.accept('c1', 'r2', chunk(0, 400, 'r2'))
    player.accept('c2', 'r9', chunk(0, 400, 'r9'))
    expect(player.activeId()).toBe('r1')
    expect(ctx.started()).toHaveLength(1)
  })

  it('plays nothing before it is armed', () => {
    const fresh = newPlayer()
    fresh.accept('c1', 'r1', chunk(0, 400))
    expect(fresh.activeId()).toBeNull()
    expect(ctx.started()).toHaveLength(0)
  })
})

describe('start buffer and scheduling', () => {
  it('holds the start buffer, then schedules what it holds back to back', () => {
    feed([0, chunk(0)], [50, chunk(1)])
    expect(ctx.started()).toHaveLength(0)
    expect(player.activeId()).toBe('r1')
    feed([100, chunk(2)])
    const starts = ctx.started().map((s) => s.startAt!)
    expect(starts[0]).toBeCloseTo(0.02)
    expect(starts[1]).toBeCloseTo(0.12)
    expect(starts[2]).toBeCloseTo(0.22)
  })

  it('schedules each later chunk on arrival, right after the one before', () => {
    feed([0, chunk(0, 300)], [100, chunk(1)])
    expect(ctx.started()[1].startAt).toBeCloseTo(0.32)
  })

  it('production slower than real time waits for the whole reply, then plays it back to back', () => {
    feed([0, chunk(0)], [300, chunk(1)], [600, chunk(2)], [900, chunk(3)])
    expect(ctx.started()).toHaveLength(0)
    feed([950, audioEnd(4, 400)])
    const starts = ctx.started().map((s) => s.startAt!)
    expect(starts).toHaveLength(4)
    starts.forEach((start, i) => expect(start).toBeCloseTo(0.02 + i * 0.1))
  })

  it('an underrun rebuffers to the start buffer before scheduling again', () => {
    feed([0, chunk(0, 300)])
    ctx.advanceTo(1)
    feed([1000, chunk(1)], [1050, chunk(2)])
    expect(ctx.started()).toHaveLength(1)
    feed([1100, chunk(3)])
    expect(ctx.started()).toHaveLength(4)
    expect(ctx.started()[1].startAt).toBeCloseTo(1.02)
  })

  it('a short reply held below the start buffer plays at audio_end', () => {
    feed([0, chunk(0, 200)], [10, audioEnd(1, 200)])
    expect(ctx.started()).toHaveLength(1)
  })
})

describe('falling back to the stored clip', () => {
  it('an index gap drops what it holds and plays the stored clip at done', async () => {
    feed([0, chunk(0, 300)], [100, chunk(2)])
    expect(ctx.started()[0].stopped).toBe(true)
    feed([200, done(['attachment:clip.wav'])])
    await settle()
    expect(fetchClip).toHaveBeenCalledWith('attachment:clip.wav')
    const playing = ctx.started().filter((s) => !s.stopped)
    expect(playing).toHaveLength(1)
    expect(playing[0].buffer?.duration).toBe(CLIP_SECONDS)
    expect(player.activeId()).toBe('r1')
  })

  it('what was heard before the fallback is still reported by a barge-in before done', () => {
    feed([0, chunk(0, 5000)])
    ctx.advanceTo(4.1)
    feed([4100, chunk(2)])
    player.stop('barge-in')
    expect(onInterrupted).toHaveBeenCalledWith('r1', 4080)
  })

  it('audio_end totals that differ from what arrived fall back to the clip too', async () => {
    feed([0, chunk(0, 300)], [10, audioEnd(2, 400)], [20, done(['attachment:clip.wav'])])
    await settle()
    expect(fetchClip).toHaveBeenCalledTimes(1)
  })

  it('a reply with no chunks but a stored clip plays the clip', async () => {
    feed([0, audioEnd(0, 0)], [10, done(['attachment:img.png', 'attachment:clip.wav'])])
    await settle()
    expect(fetchClip).toHaveBeenCalledWith('attachment:clip.wav')
    expect(ctx.started()).toHaveLength(1)
    ctx.advanceTo(CLIP_SECONDS + 1)
    expect(player.lastOutcome()).toEqual({ id: 'r1', completed: true })
  })

  it('a reply with no chunks and no clip ends the reading as not completed', () => {
    const listener = vi.fn()
    player.subscribe(listener)
    feed([0, done([])])
    expect(player.activeId()).toBeNull()
    expect(player.lastOutcome()).toEqual({ id: 'r1', completed: false })
    expect(listener).toHaveBeenCalled()
  })

  it('a clip that cannot be fetched ends the reading as not completed', async () => {
    fetchClip.mockRejectedValueOnce(new Error('404'))
    feed([0, done(['attachment:clip.wav'])])
    await settle()
    expect(player.activeId()).toBeNull()
    expect(player.lastOutcome()).toEqual({ id: 'r1', completed: false })
  })
})

describe('blocked playback', () => {
  it('a context that is not running at the first schedule fails the reading', () => {
    ctx.state = 'suspended'
    feed([0, chunk(0, 400)])
    expect(ctx.started()).toHaveLength(0)
    expect(player.activeId()).toBeNull()
    expect(player.lastOutcome()).toEqual({ id: 'r1', completed: false })
  })

  it('unlock resumes the context', () => {
    expect(ctx.resumes).toBe(1)
  })
})

describe('heard time', () => {
  it('sums what each scheduled piece has played so far', () => {
    feed([0, chunk(0, 300)], [10, chunk(1, 300)])
    ctx.advanceTo(0.42)
    expect(player.heardMs()).toBe(400)
  })
})

describe('stop', () => {
  it('a barge-in stops every source and reports what was heard', () => {
    feed([0, chunk(0, 300)], [10, chunk(1, 300)])
    ctx.advanceTo(0.12)
    expect(player.stop('barge-in')).toBe(100)
    expect(ctx.started().every((s) => s.stopped)).toBe(true)
    expect(onInterrupted).toHaveBeenCalledWith('r1', 100)
    expect(player.activeId()).toBeNull()
    expect(player.lastOutcome()).toEqual({ id: 'r1', completed: false })
  })

  it('a stop with no reason is a barge-in (the loop stops its reply voice that way)', () => {
    feed([0, chunk(0, 300)])
    player.stop()
    expect(onInterrupted).toHaveBeenCalledTimes(1)
  })

  it('turning the mode off silences the reply without reporting a cut', () => {
    feed([0, chunk(0, 300)])
    player.stop('mode-off')
    expect(ctx.started()[0].stopped).toBe(true)
    expect(onInterrupted).not.toHaveBeenCalled()
  })

  it('a second stop reports nothing more', () => {
    feed([0, chunk(0, 300)])
    player.stop('barge-in')
    player.stop('barge-in')
    expect(onInterrupted).toHaveBeenCalledTimes(1)
  })

  it('arm clears the last outcome', () => {
    feed([0, done([])])
    expect(player.lastOutcome()).toEqual({ id: 'r1', completed: false })
    player.arm('c1', onInterrupted)
    expect(player.lastOutcome()).toBeNull()
  })

  it('a barge-in before any frame reports the running reply id with 0 ms', () => {
    expect(player.stop('barge-in', 'r1')).toBe(0)
    expect(onInterrupted).toHaveBeenCalledWith('r1', 0)
  })

  it('a mode-off stop with a running id reports nothing', () => {
    player.stop('mode-off', 'r1')
    expect(onInterrupted).not.toHaveBeenCalled()
  })

  it('a bound reply id wins over the one passed in', () => {
    feed([0, chunk(0, 300)])
    player.stop('barge-in', 'other')
    expect(onInterrupted).toHaveBeenCalledWith('r1', expect.any(Number))
  })
})

describe('AA-2: the reading lasts until the reply is done and the queue has drained', () => {
  it('a reply that drains before done stays active through the gap, and done completes it', () => {
    const listener = vi.fn()
    player.subscribe(listener)
    feed([0, chunk(0, 200)], [10, audioEnd(1, 200)])
    ctx.advanceTo(3)
    clock = 3000
    expect(player.activeId()).toBe('r1')
    expect(player.lastOutcome()).toBeNull()
    feed([3000, done(['attachment:clip.wav'])])
    expect(player.activeId()).toBeNull()
    expect(player.lastOutcome()).toEqual({ id: 'r1', completed: true })
    expect(listener).toHaveBeenCalled()
    expect(fetchClip).not.toHaveBeenCalled()
  })

  it('done before the queue drains completes the reading when it drains', () => {
    feed([0, chunk(0, 400)], [10, audioEnd(1, 400)], [20, done()])
    expect(player.activeId()).toBe('r1')
    ctx.advanceTo(1)
    expect(player.lastOutcome()).toEqual({ id: 'r1', completed: true })
  })

  it('a reply that drains before an error ends as not completed', () => {
    feed([0, chunk(0, 200)], [10, audioEnd(1, 200)])
    ctx.advanceTo(2)
    feed([2000, failed])
    expect(player.activeId()).toBeNull()
    expect(player.lastOutcome()).toEqual({ id: 'r1', completed: false })
  })

  it('an error mid-play stops the audio and the done after it changes nothing', () => {
    feed([0, chunk(0, 400)], [10, failed], [20, done(['attachment:clip.wav'])])
    expect(ctx.started()[0].stopped).toBe(true)
    expect(player.lastOutcome()).toEqual({ id: 'r1', completed: false })
    expect(fetchClip).not.toHaveBeenCalled()
  })
})

describe('risky paths (review Q7)', () => {
  it('a stop while the stored clip is being fetched schedules nothing when the fetch comes back', async () => {
    let deliver!: (b: ArrayBuffer) => void
    fetchClip.mockImplementationOnce(() => new Promise((resolve) => { deliver = resolve }))
    feed([0, done(['attachment:clip.wav'])])
    expect(fetchClip).toHaveBeenCalledTimes(1)
    player.stop('mode-off')
    deliver(new ArrayBuffer(8))
    await settle()
    expect(ctx.started()).toHaveLength(0)
    expect(player.activeId()).toBeNull()
  })

  it('a reply waiting to be played whole plays what it holds when done comes with no audio_end, and completes', () => {
    feed([0, chunk(0)], [300, chunk(1)], [600, chunk(2)], [900, chunk(3)])
    expect(ctx.started()).toHaveLength(0)
    feed([950, done(['attachment:clip.wav'])])
    expect(ctx.started()).toHaveLength(4)
    ctx.advanceTo(1)
    expect(player.lastOutcome()).toEqual({ id: 'r1', completed: true })
    expect(fetchClip).not.toHaveBeenCalled()
  })

  it('a context the system interrupted at the first schedule fails the reading', () => {
    ctx.state = 'interrupted'
    feed([0, chunk(0, 400)])
    expect(ctx.started()).toHaveLength(0)
    expect(player.activeId()).toBeNull()
    expect(player.lastOutcome()).toEqual({ id: 'r1', completed: false })
  })

  it('re-arming while a reading is active silences it and leaves no outcome', () => {
    feed([0, chunk(0, 400)])
    expect(player.activeId()).toBe('r1')
    player.arm('c1', onInterrupted)
    expect(ctx.started().every((s) => s.stopped)).toBe(true)
    expect(player.activeId()).toBeNull()
    expect(player.lastOutcome()).toBeNull()
    expect(onInterrupted).not.toHaveBeenCalled()
  })
})

describe('AA-3: dispose', () => {
  it('stops every source, closes the context once and reports no cut', () => {
    feed([0, chunk(0, 400)])
    player.dispose()
    player.dispose()
    expect(ctx.started()[0].stopped).toBe(true)
    expect(ctx.closes).toBe(1)
    expect(onInterrupted).not.toHaveBeenCalled()
  })

  it('makes every later call a no-op that creates no context and schedules nothing', () => {
    const fresh = newPlayer()
    fresh.dispose()
    fresh.unlock()
    fresh.arm('c1', onInterrupted)
    fresh.accept('c1', 'r1', chunk(0, 400))
    expect(contextsMade).toBe(1)
    expect(ctx.started()).toHaveLength(0)
  })

  it('before any unlock closes nothing', () => {
    ctx = new FakeContext()
    const fresh = newPlayer()
    fresh.dispose()
    expect(ctx.closes).toBe(0)
  })

  it('swallows a context that refuses to close', async () => {
    ctx.closeFails = true
    player.dispose()
    await settle()
    expect(ctx.closes).toBe(1)
  })
})
