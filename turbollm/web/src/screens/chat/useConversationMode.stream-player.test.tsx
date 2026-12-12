// The conversation loop driven by a real StreamPlayer (on a fake AudioContext and clock) as its reply voice: QA-PG-2.
// A one-sentence reply on a fast engine plays out while the daemon is still saving its clip. The loop only leaves
// `generating` when the stream ends, and then needs the reply voice to be active within SPEAK_CLAIM_MS - so a player
// that went quiet the moment its queue drained would make the loop drop to idle and never reopen the mic.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatFrame, Message } from '../../lib/chat-types'
import type { HandsFreeEvents } from '../../lib/voice/hands-free-session'
import { StreamPlayer, type AudioContextLike } from '../../lib/voice/stream-player'
import { VOICE_VIEW_OFF, voiceView } from '../../lib/voice/voice-view'
import { useConversationMode, type ConversationSession } from './useConversationMode'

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

interface Props { replyStreaming: boolean }

let audio: ReturnType<typeof fakeAudioContext>
let player: StreamPlayer

function setup() {
  const props: Props = { replyStreaming: false }
  const gates: string[] = []
  let events!: HandsFreeEvents
  const session: ConversationSession = {
    start: vi.fn(async () => {}), stop: vi.fn(), setGate: vi.fn((gate: string) => { gates.push(gate) }), commit: vi.fn(),
    discard: vi.fn(), resumeCapture: vi.fn(), ownTurn: vi.fn(), continueTurn: vi.fn(), forceTurnEnd: vi.fn(), reading: vi.fn(),
    health: () => ({ vad: 'silero', turn: 'smart-turn', bargeIn: true }),
  }
  const phases: string[] = []
  const hook = renderHook((p: Props) => {
    const mode = useConversationMode({
      voice: { phase: 'idle', start: vi.fn(), cancel: vi.fn() },
      replyStreaming: p.replyStreaming,
      canListen: true,
      chatKey: 'c1',
      stopGeneration: vi.fn(async () => {}),
      liveReplyId: () => null,
      liveContent: () => null,
      replyMarkdown: () => null,
      onToolCall: () => () => {},
      enabled: true,
      replyVoice: () => player,
      transcribe: async () => 'what I said',
      clipRoute: () => 'text',
      // The screen arms the player as it sends.
      sendText: () => {
        player.arm('c1', vi.fn())
        hook.result.current.emit({ type: 'message-sent', cascade: true })
      },
      sendClip: vi.fn(),
      createSession: (e) => { events = e; return session },
    })
    if (phases[phases.length - 1] !== mode.phase) phases.push(mode.phase)
    return mode
  }, { initialProps: props })
  const update = (change: Partial<Props>): void => {
    Object.assign(props, change)
    act(() => hook.rerender({ ...props }))
  }
  /** The worker hears one utterance, which is transcribed and sent. */
  const speakOneTurn = async (): Promise<void> => {
    act(() => events.speechStart(0))
    act(() => events.turnEnd({ blob: new Blob(['RIFF']), durationMs: 900 }, 800))
    await act(async () => {}) // the transcription answers
  }
  /** One spoken turn up to the reply starting to stream. */
  const sendOneClipAndStartReply = async (): Promise<void> => {
    act(() => hook.result.current.enable())
    await speakOneTurn()
    update({ replyStreaming: true })
  }
  const deliver = (frame: ChatFrame): void => act(() => player.accept('c1', 'r1', frame))
  return { ...hook, update, sendOneClipAndStartReply, speakOneTurn, deliver, phases, gates, session }
}

beforeEach(() => {
  vi.useFakeTimers()
  audio = fakeAudioContext()
  player = new StreamPlayer({ createContext: () => audio.context, now: () => 0, fetchClip: () => Promise.reject(new Error('no clip')) })
  player.unlock()
})

afterEach(() => {
  vi.useRealTimers()
  voiceView.patch(VOICE_VIEW_OFF)
})

describe('QA-PG-2: a short reply that plays out before the stream ends', () => {
  it('still reopens the mic after the daemon takes 2 s more to save the clip', async () => {
    const h = setup()
    await h.sendOneClipAndStartReply()
    h.deliver(audioChunk(200))
    h.deliver(audioEnd(200))
    act(() => audio.advanceTo(1))
    act(() => { vi.advanceTimersByTime(2000) })
    expect(h.result.current.phase).toBe('generating')
    h.update({ replyStreaming: false })
    h.deliver(done(['attachment:clip.wav']))
    act(() => { vi.advanceTimersByTime(SPEAK_GRACE_CHECK_MS) })
    expect(h.phases).toEqual(['idle', 'listening', 'capturing', 'transcribing', 'generating', 'speaking', 'listening'])
    expect(h.gates).toEqual(['open', 'closed', 'open'])
  })
})

describe('the real order: the player hears done before the page sees the stream end', () => {
  it('a one-chunk reply drained before done still counts as spoken, and the mic reopens', async () => {
    const h = setup()
    await h.sendOneClipAndStartReply()
    h.deliver(audioChunk(200))
    h.deliver(audioEnd(200))
    act(() => audio.advanceTo(1))
    h.deliver(done(['attachment:clip.wav']))
    expect(player.activeId()).toBeNull()
    h.update({ replyStreaming: false })
    act(() => { vi.advanceTimersByTime(SPEAK_GRACE_CHECK_MS) })
    expect(h.phases).toEqual(['idle', 'listening', 'capturing', 'transcribing', 'generating', 'speaking', 'listening'])
    expect(h.gates).toEqual(['open', 'closed', 'open'])
  })
})

describe('a reading from the player\'s previous turn', () => {
  it('is not taken as the next turn\'s: a reply that brings the player nothing still fails to be heard', async () => {
    const h = setup()
    await h.sendOneClipAndStartReply()
    h.deliver(audioChunk(200))
    h.deliver(audioEnd(200))
    act(() => audio.advanceTo(1))
    h.deliver(done(['attachment:clip.wav']))
    h.update({ replyStreaming: false })
    act(() => { vi.advanceTimersByTime(SPEAK_GRACE_CHECK_MS) })
    expect(h.result.current.phase).toBe('listening')
    expect(player.lastOutcome()).toEqual({ id: 'r1', completed: true })

    await h.speakOneTurn()
    h.update({ replyStreaming: true })
    h.update({ replyStreaming: false })
    act(() => { vi.advanceTimersByTime(SPEAK_GRACE_CHECK_MS) })
    expect(h.result.current.phase).toBe('idle')
    expect(h.gates).toEqual(['open', 'closed', 'open', 'closed'])
  })
})

describe('a reply with no audio and no clip', () => {
  it('ends the turn through speak-failed, with the mode still on', async () => {
    const h = setup()
    await h.sendOneClipAndStartReply()
    h.deliver(done([]))
    h.update({ replyStreaming: false })
    act(() => { vi.advanceTimersByTime(2000) })
    expect(h.result.current.phase).toBe('idle')
    expect(h.result.current.active).toBe(true)
    expect(h.gates).toEqual(['open', 'closed'])
  })
})


// Review P4 B-1: a pure-voice reply is "Speaking" while its audio plays, not "Thinking" (arch §1.6, H-08).
describe('the overlay while a spoken reply plays', () => {
  it('says Thinking until the player takes the reply, then Speaking', async () => {
    const h = setup()
    await h.sendOneClipAndStartReply()
    expect(voiceView.get().label).toBe('thinking')
    h.deliver(audioChunk(400))
    expect(player.activeId()).not.toBeNull()
    expect(voiceView.get().label).toBe('speaking')
  })

  it('says Thinking again for the next reply until its audio plays', async () => {
    const h = setup()
    await h.sendOneClipAndStartReply()
    h.deliver(audioChunk(200))
    h.deliver(audioEnd(200))
    act(() => audio.advanceTo(1))
    h.deliver(done(['attachment:clip.wav']))
    h.update({ replyStreaming: false })
    act(() => { vi.advanceTimersByTime(SPEAK_GRACE_CHECK_MS) })
    await h.speakOneTurn()
    h.update({ replyStreaming: true })
    expect(voiceView.get().label).toBe('thinking')
  })
})
