// StreamPlayer.level(): how loud the reply sounds now, read from the samples it scheduled, on a fake AudioContext.
// Kept apart from stream-player.test.ts, whose tests pin the player's playback and stay as they are (ADR-500 X-5).
import { beforeEach, describe, expect, it } from 'vitest'
import type { ChatFrame, Message } from '../chat-types'
import type { ReplyVoice } from './reply-voice'
import { StreamPlayer, type AudioContextLike } from './stream-player'

const RATE = 24_000

class FakeSource {
  buffer: unknown = null
  onended: (() => void) | null = null
  connect(): void {}
  start(): void {}
  stop(): void { this.onended?.() }
}

class FakeContext implements AudioContextLike {
  currentTime = 0
  outputLatency: number | undefined = undefined
  state: 'suspended' | 'running' | 'closed' | 'interrupted' = 'running'
  readonly destination = {}
  clip = new Float32Array(0)
  resume(): Promise<void> { return Promise.resolve() }
  close(): Promise<void> { return Promise.resolve() }
  createBuffer(_channels: number, length: number, sampleRate: number) {
    const data = new Float32Array(length)
    return { getChannelData: () => data, duration: length / sampleRate }
  }
  createBufferSource(): FakeSource { return new FakeSource() }
  decodeAudioData() {
    const { clip } = this
    return Promise.resolve({ duration: clip.length / RATE, sampleRate: RATE, length: clip.length, getChannelData: () => clip })
  }
}

/** `ms` of PCM16 at one steady amplitude (a square wave, so its RMS is the amplitude). */
function pcmAt(amplitude: number, ms: number): string {
  const value = Math.round(amplitude * 32767)
  let bytes = ''
  for (let i = 0; i < (ms * RATE) / 1000; i++) {
    const sample = (i % 2 ? -value : value) & 0xffff
    bytes += String.fromCharCode(sample & 0xff, sample >> 8)
  }
  return btoa(bytes)
}

function chunk(index: number, amplitude: number, ms: number): ChatFrame {
  return { event: 'audio_chunk', data: { replyId: 'r1', index, sampleRate: RATE, pcm16: pcmAt(amplitude, ms) } }
}

/** The first piece starts 20 ms after the clock (the player's schedule lead). */
const FIRST_START_S = 0.02

let ctx: FakeContext
let player: StreamPlayer

beforeEach(() => {
  ctx = new FakeContext()
  player = new StreamPlayer({
    createContext: () => ctx,
    now: () => 0,
    fetchClip: async () => new ArrayBuffer(8),
    startBufferMs: 100,
  })
  player.unlock()
  player.arm('c1', () => {})
})

function play(...frames: ChatFrame[]): void {
  for (const frame of frames) player.accept('c1', 'r1', frame)
}

describe('StreamPlayer.level', () => {
  it('has no level while it reads no reply', () => {
    expect(player.level()).toBeNull()
  })

  it('offers its level to whoever hears the reply through it as a reply voice', () => {
    const voice: ReplyVoice = player
    play(chunk(0, 0.5, 200))
    ctx.currentTime = FIRST_START_S + 0.1
    expect(voice.level?.()).toBeCloseTo(0.5, 3)
  })

  it('is the loudness (RMS) of the samples playing now', () => {
    play(chunk(0, 0.5, 200))
    ctx.currentTime = FIRST_START_S + 0.1
    expect(player.level()).toBeCloseTo(0.5, 3)
  })

  it('follows the audio clock from one piece to the next', () => {
    play(chunk(0, 0.5, 100), chunk(1, 0.1, 100))
    ctx.currentTime = FIRST_START_S + 0.09
    expect(player.level()).toBeCloseTo(0.5, 3)
    ctx.currentTime = FIRST_START_S + 0.19
    expect(player.level()).toBeCloseTo(0.1, 3)
  })

  it('is silent, not absent, while the reply is read but nothing sounds yet', () => {
    play(chunk(0, 0.5, 50))
    expect(player.activeId()).toBe('r1')
    expect(player.level()).toBe(0)
  })

  it('reads what the listener hears now, behind the clock by the output latency', () => {
    ctx.outputLatency = 0.1
    play(chunk(0, 0.5, 100), chunk(1, 0.1, 100))
    ctx.currentTime = FIRST_START_S + 0.19
    expect(player.level()).toBeCloseTo(0.5, 3)
  })

  it('has no level once the reply is stopped', () => {
    play(chunk(0, 0.5, 200))
    ctx.currentTime = FIRST_START_S + 0.1
    player.stop('barge-in')
    expect(player.level()).toBeNull()
  })

  it('is the loudness of the stored clip when the reply plays from it', async () => {
    ctx.clip = Float32Array.from({ length: RATE }, (_, i) => (i % 2 ? -0.3 : 0.3))
    const message = { id: 'r1', attachments: ['data:audio/wav;base64,AAAA'] } as unknown as Message
    play({ event: 'done', data: { message } })
    for (let i = 0; i < 10; i++) await Promise.resolve()
    ctx.currentTime = FIRST_START_S + 0.5
    expect(player.level()).toBeCloseTo(0.3, 3)
  })
})
