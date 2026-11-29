// The conversation loop driven by a real StreamPlayer (on a fake AudioContext and clock) as its reply voice: QA-PG-2.
// A one-sentence reply on a fast engine plays out while the daemon is still saving its clip. The loop only leaves
// `generating` when the stream ends, and then needs the reply voice to be active within SPEAK_CLAIM_MS - so a player
// that went quiet the moment its queue drained would make the loop drop to idle and never reopen the mic.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatFrame, Message } from '../../lib/chat-types'
import { StreamPlayer, type AudioContextLike } from '../../lib/voice/stream-player'
import { useConversationMode } from './useConversationMode'
import type { VoicePhase } from './useVoiceInput'

const RATE = 24_000
/** Longer than the loop's claim grace (SPEAK_CLAIM_MS), so a speak-failed would have landed by then. */
const SPEAK_GRACE_CHECK_MS = 2000

interface FakeSource {
  buffer: { duration: number } | null
  startAt: number | null
  ended: boolean
  onended: (() => void) | null
}

/** Just enough AudioContext: the audio clock moves only on advanceTo, which ends every source played out by then. */
function fakeAudioContext() {
  const sources: FakeSource[] = []
  const context = {
    currentTime: 0,
    state: 'running' as const,
    destination: {},
    resume: () => Promise.resolve(),
    close: () => Promise.resolve(),
    createBuffer: (_channels: number, length: number, sampleRate: number) => {
      const data = new Float32Array(length)
      return { getChannelData: () => data, duration: length / sampleRate }
    },
    createBufferSource: () => {
      const source: FakeSource & { connect(): void; start(when: number): void; stop(): void } = {
        buffer: null, startAt: null, ended: false, onended: null,
        connect: () => {},
        start: (when) => { source.startAt = when },
        stop: () => { if (!source.ended) { source.ended = true; source.onended?.() } },
      }
      sources.push(source)
      return source
    },
    decodeAudioData: () => Promise.reject(new Error('no clip in this test')),
  }
  const advanceTo = (seconds: number): void => {
    context.currentTime = seconds
    for (const source of sources) {
      const played = source.startAt !== null && source.startAt + (source.buffer?.duration ?? 0) <= seconds
      if (played && !source.ended) { source.ended = true; source.onended?.() }
    }
  }
  return { context: context as AudioContextLike, advanceTo, sources }
}

function audioChunk(ms: number): ChatFrame {
  return { event: 'audio_chunk', data: { replyId: 'r1', index: 0, sampleRate: RATE, pcm16: btoa('\0'.repeat(ms * RATE / 1000 * 2)) } }
}

function audioEnd(ms: number): ChatFrame {
  return { event: 'audio_end', data: { replyId: 'r1', chunks: 1, samples: ms * RATE / 1000, sampleRate: RATE } }
}

function done(attachments: string[]): ChatFrame {
  return { event: 'done', data: { message: { id: 'r1', attachments } as unknown as Message } }
}

interface Props { voicePhase: VoicePhase; replyStreaming: boolean }

let audio: ReturnType<typeof fakeAudioContext>
let player: StreamPlayer

function setup() {
  const props: Props = { voicePhase: 'idle', replyStreaming: false }
  const start = vi.fn(async () => {})
  const phases: string[] = []
  const hook = renderHook((p: Props) => {
    const mode = useConversationMode({
      voice: { phase: p.voicePhase, start, cancel: vi.fn() },
      replyStreaming: p.replyStreaming,
      canListen: true,
      chatKey: 'c1',
      stopReply: vi.fn(),
      enabled: true,
      replyVoice: () => player,
    })
    if (phases[phases.length - 1] !== mode.phase) phases.push(mode.phase)
    return mode
  }, { initialProps: props })
  const update = (change: Partial<Props>): void => {
    Object.assign(props, change)
    act(() => hook.rerender({ ...props }))
  }
  /** One spoken turn up to the reply starting to stream; the screen arms the player as it sends. */
  const sendOneClipAndStartReply = (): void => {
    act(() => hook.result.current.enable())
    for (const phase of ['starting', 'recording', 'transcribing'] as const) update({ voicePhase: phase })
    player.arm('c1', vi.fn())
    act(() => hook.result.current.emit({ type: 'message-sent' }))
    update({ voicePhase: 'idle' })
    update({ replyStreaming: true })
  }
  const deliver = (frame: ChatFrame): void => act(() => player.accept('c1', 'r1', frame))
  return { ...hook, update, sendOneClipAndStartReply, deliver, phases, start }
}

beforeEach(() => {
  vi.useFakeTimers()
  audio = fakeAudioContext()
  player = new StreamPlayer({ createContext: () => audio.context, now: () => 0, fetchClip: () => Promise.reject(new Error('no clip')) })
  player.unlock()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('QA-PG-2: a short reply that plays out before the stream ends', () => {
  it('still reopens the mic after the daemon takes 2 s more to save the clip', () => {
    const h = setup()
    h.sendOneClipAndStartReply()
    h.deliver(audioChunk(200))
    h.deliver(audioEnd(200))
    act(() => audio.advanceTo(1))
    act(() => { vi.advanceTimersByTime(2000) })
    expect(h.result.current.phase).toBe('generating')
    h.update({ replyStreaming: false })
    h.deliver(done(['attachment:clip.wav']))
    act(() => { vi.advanceTimersByTime(SPEAK_GRACE_CHECK_MS) })
    expect(h.phases).toEqual(['idle', 'recording', 'transcribing', 'generating', 'speaking', 'recording'])
    expect(h.start).toHaveBeenCalledTimes(2)
  })
})

describe('the real order: the player hears done before the page sees the stream end', () => {
  it('a one-chunk reply drained before done still counts as spoken, and the mic reopens', () => {
    const h = setup()
    h.sendOneClipAndStartReply()
    h.deliver(audioChunk(200))
    h.deliver(audioEnd(200))
    act(() => audio.advanceTo(1))
    h.deliver(done(['attachment:clip.wav']))
    expect(player.activeId()).toBeNull()
    h.update({ replyStreaming: false })
    act(() => { vi.advanceTimersByTime(SPEAK_GRACE_CHECK_MS) })
    expect(h.phases).toEqual(['idle', 'recording', 'transcribing', 'generating', 'speaking', 'recording'])
    expect(h.start).toHaveBeenCalledTimes(2)
  })
})

describe('a reading from the player\'s previous turn', () => {
  it('is not taken as the next turn\'s: a reply that brings the player nothing still fails to be heard', () => {
    const h = setup()
    h.sendOneClipAndStartReply()
    h.deliver(audioChunk(200))
    h.deliver(audioEnd(200))
    act(() => audio.advanceTo(1))
    h.deliver(done(['attachment:clip.wav']))
    h.update({ replyStreaming: false })
    act(() => { vi.advanceTimersByTime(SPEAK_GRACE_CHECK_MS) })
    expect(h.result.current.phase).toBe('recording')
    expect(player.lastOutcome()).toEqual({ id: 'r1', completed: true })

    for (const phase of ['transcribing'] as const) h.update({ voicePhase: phase })
    player.arm('c1', vi.fn())
    act(() => h.result.current.emit({ type: 'message-sent' }))
    h.update({ voicePhase: 'idle' })
    h.update({ replyStreaming: true })
    h.update({ replyStreaming: false })
    act(() => { vi.advanceTimersByTime(SPEAK_GRACE_CHECK_MS) })
    expect(h.result.current.phase).toBe('idle')
    expect(h.start).toHaveBeenCalledTimes(2)
  })
})

describe('a reply with no audio and no clip', () => {
  it('ends the turn through speak-failed, with the mode still on', () => {
    const h = setup()
    h.sendOneClipAndStartReply()
    h.deliver(done([]))
    h.update({ replyStreaming: false })
    act(() => { vi.advanceTimersByTime(2000) })
    expect(h.result.current.phase).toBe('idle')
    expect(h.result.current.active).toBe(true)
    expect(h.start).toHaveBeenCalledTimes(1)
  })
})

