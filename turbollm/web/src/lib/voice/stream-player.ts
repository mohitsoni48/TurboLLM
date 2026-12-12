// Plays a pure-voice reply while the daemon is still producing it (ADR-485 D4, ADR-486 section 3.5): the reply's PCM16
// chunks arrive on the chat stream and are scheduled back to back on one AudioContext. It is the conversation loop's reply
// voice for such a turn, in place of the browser speaker (ReplyVoice).
//
// A reading lasts from the reply's first chunk until the reply is done AND its audio has played out (AA-2): a short reply
// can finish playing while the daemon is still saving its clip, and the loop must not read that gap as "nothing is speaking".
// The AudioContext and the clock are passed in, so the whole player runs on fakes in tests.
import { isAudioAttachment } from '../../screens/chat/AttachmentImage'
import type { AudioChunkFrame, AudioEndFrame, ChatFrame, Message } from '../chat-types'
import type { ReplyVoice } from './reply-voice'

export interface AudioContextLike {
  readonly currentTime: number
  /** Seconds between the audio clock and what reaches the listener (a browser's AudioContext gives it). */
  readonly outputLatency?: number
  /** 'interrupted': the system took the audio away (an incoming call on iOS); like 'suspended', not playing. */
  readonly state: 'suspended' | 'running' | 'closed' | 'interrupted'
  readonly destination: unknown
  resume(): Promise<void>
  close(): Promise<void>
  createBuffer(channels: number, length: number, sampleRate: number): { getChannelData(c: number): Float32Array; duration: number }
  // `onended` as the browser types it (it is handed the event); the player only assigns it.
  createBufferSource(): { buffer: unknown; connect(d: unknown): void; start(when: number): void; stop(): void; onended: ((ev: Event) => unknown) | null }
  decodeAudioData(data: ArrayBuffer): Promise<{ duration: number; sampleRate: number; getChannelData(c: number): Float32Array; length: number }>
}

export interface StreamPlayerOptions {
  createContext: () => AudioContextLike          // () => new AudioContext() in the app
  now: () => number                              // performance.now in the app
  fetchClip: (attachment: string) => Promise<ArrayBuffer>   // GET /api/v1/attachments/:id with authHeaders
  startBufferMs?: number                         // default 300, spike S1 fixes it
  minRealtimeFactor?: number                     // default 1.1, spike S1 fixes it
}

export type PlayerPhase = 'idle' | 'armed' | 'buffering' | 'playing' | 'whole' | 'clip' | 'drained' | 'stopped' | 'failed'

export type StopReason = 'barge-in' | 'mode-off'

const DEFAULT_START_BUFFER_MS = 300
const DEFAULT_MIN_REALTIME_FACTOR = 1.1
/** How far ahead of the audio clock a piece is started, so its start is never already in the past. */
const SCHEDULE_LEAD_S = 0.02
/** Phases in which the player follows no reply: frames are ignored until the next arm. */
const NOT_FOLLOWING: ReadonlySet<PlayerPhase> = new Set<PlayerPhase>(['idle', 'stopped', 'failed'])

/** How much of the audio just heard the level is measured over: about one syllable's attack. */
const LEVEL_WINDOW_S = 0.05

type Source = ReturnType<AudioContextLike['createBufferSource']>
/** A piece's own samples (its first channel), kept for the level while it plays. */
interface Sound { samples: Float32Array; sampleRate: number }
interface Piece { buffer: unknown; duration: number; sound: Sound }
interface ScheduledPiece { startAt: number; duration: number }
interface SoundingPiece { startAt: number; sound: Sound }

/** PCM16 little-endian, base64, to float samples: int16 / 32768. */
export function pcm16ToFloat(base64: string): Float32Array {
  const bytes = atob(base64)
  const samples = new Float32Array(bytes.length >> 1)
  for (let i = 0; i < samples.length; i++) {
    const unsigned = bytes.charCodeAt(2 * i) | (bytes.charCodeAt(2 * i + 1) << 8)
    samples[i] = (unsigned >= 0x8000 ? unsigned - 0x10000 : unsigned) / 32768
  }
  return samples
}

export class StreamPlayer implements ReplyVoice {
  private readonly startBufferMs: number
  private readonly minRealtimeFactor: number
  private context: AudioContextLike | null = null
  private disposed = false
  private phase: PlayerPhase = 'idle'
  private convId: string | null = null
  private onInterrupted: (replyId: string, heardMs: number) => void = () => {}
  private replyId: string | null = null
  private active: string | null = null
  private outcome: { id: string; completed: boolean } | null = null
  private replyDone = false
  private rateChecked = false
  private firstChunkAt = 0
  private producedMs = 0
  private arrivedChunks = 0
  private arrivedSamples = 0
  private held: Piece[] = []
  private heldMs = 0
  private scheduled: ScheduledPiece[] = []
  /** What of the live audio had been heard when the reply fell back to its stored clip. */
  private heardBeforeClipMs = 0
  /** The sources playing or due to play, each with what it plays. */
  private readonly live = new Map<Source, SoundingPiece>()
  private nextStart = 0
  /** Goes up whenever what is playing is dropped, so a clip still being fetched for it is not played after. */
  private generation = 0
  private readonly listeners = new Set<() => void>()

  constructor(private readonly options: StreamPlayerOptions) {
    this.startBufferMs = options.startBufferMs ?? DEFAULT_START_BUFFER_MS
    this.minRealtimeFactor = options.minRealtimeFactor ?? DEFAULT_MIN_REALTIME_FACTOR
  }

  activeId = (): string | null => this.active

  lastOutcome = (): { id: string; completed: boolean } | null => this.outcome

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Called from the user's tap that turns the mode on: a context resumed inside a gesture may play later. */
  unlock = (): void => {
    if (this.disposed) return
    this.audio().resume().catch(() => {})
  }

  /** Play the next reply of this chat; `onInterrupted` hears what was played when a barge-in cuts it. */
  arm = (convId: string, onInterrupted: (replyId: string, heardMs: number) => void): void => {
    if (this.disposed) return
    this.silence()
    if (this.active !== null) this.finish(false, 'idle')
    this.resetReading()
    // The last reading's outcome is the previous reply's: the loop must never take it as the armed reply's.
    this.outcome = null
    this.convId = convId
    this.onInterrupted = onInterrupted
    this.phase = 'armed'
  }

  accept = (convId: string, replyId: string, frame: ChatFrame): void => {
    if (!this.follows(convId, replyId)) return
    switch (frame.event) {
      case 'audio_chunk': return this.takeChunk(frame.data)
      case 'audio_end': return this.takeEnd(frame.data)
      case 'done': return this.takeDone(frame.data.message)
      case 'error': return this.fail()
    }
  }

  /** Silence the reply and stop following it. Returns what was heard; a barge-in (the default) also reports it. */
  /** `runningReplyId`: the reply the page knows is running, for a barge-in before its first frame reached the player
   *  (nothing heard yet, 0 ms). A reply the player already follows wins. */
  stop = (reason: StopReason = 'barge-in', runningReplyId?: string): number => {
    const following = !this.disposed && !NOT_FOLLOWING.has(this.phase)
    this.silence()
    const heard = this.heardMs()
    if (!following) return heard
    this.finish(false, 'stopped')
    const interrupted = this.replyId ?? runningReplyId ?? null
    if (reason === 'barge-in' && interrupted !== null) this.onInterrupted(interrupted, heard)
    return heard
  }

  /** What was heard: of the live audio, or of the stored clip after a fallback (which replays from its start, so what
   *  was heard is the larger of the two, not their sum). */
  heardMs = (): number => {
    const now = this.context?.currentTime ?? 0
    const seconds = this.scheduled.reduce((sum, piece) => sum + playedOf(piece, now), 0)
    return Math.max(this.heardBeforeClipMs, Math.round(seconds * 1000))
  }

  /** How loud the reply sounds to the listener now: the RMS of the samples reaching them (0 while nothing sounds), or
   *  null while it reads no reply. Measured from the samples it scheduled, so the playback graph is untouched. */
  level = (): number | null => {
    if (this.active === null) return null
    const context = this.context
    if (!context) return 0
    return rmsHeardAt(this.live.values(), context.currentTime - (context.outputLatency ?? 0))
  }

  /** The screen is going away: silence, no cut reported, and the context is released. Every later call does nothing. */
  dispose = (): void => {
    if (this.disposed) return
    this.silence()
    this.disposed = true
    this.active = null
    this.phase = 'stopped'
    this.context?.close().catch(() => {})
  }

  private follows(convId: string, replyId: string): boolean {
    if (this.disposed || NOT_FOLLOWING.has(this.phase) || convId !== this.convId) return false
    this.replyId ??= replyId
    return replyId === this.replyId
  }

  private takeChunk(chunk: AudioChunkFrame): void {
    if (this.phase === 'clip') return
    if (chunk.index !== this.arrivedChunks) return this.fallBackToClip()
    const piece = this.pieceOf(chunk)
    this.claim()
    if (this.phase === 'armed') this.firstChunkAt = this.options.now()
    if (this.phase === 'armed' || this.phase === 'drained') this.phase = 'buffering'
    if (this.phase === 'playing') {
      this.schedule(piece)
      return
    }
    this.hold(piece)
    if (this.phase === 'buffering' && this.heldMs >= this.startBufferMs) this.startPlaying()
  }

  private takeEnd(end: AudioEndFrame): void {
    if (this.phase === 'clip') return
    if (end.chunks !== this.arrivedChunks || end.samples !== this.arrivedSamples) return this.fallBackToClip()
    if (end.chunks === 0) {
      this.phase = 'clip'
      return
    }
    if (this.held.length > 0) this.playHeld()
  }

  private takeDone(message: Message | null | undefined): void {
    this.replyDone = true
    if (this.phase === 'armed' || this.phase === 'clip') return void this.playClip(message)
    if (this.held.length > 0) this.playHeld()
    if (this.phase === 'drained') this.finish(true, 'idle')
  }

  /** Production at least `minRealtimeFactor` times real time streams; slower waits for the whole reply. Measured once. */
  private startPlaying(): void {
    if (!this.rateChecked) {
      this.rateChecked = true
      if (this.realtimeFactor() < this.minRealtimeFactor) {
        this.phase = 'whole'
        return
      }
    }
    this.playHeld()
  }

  private realtimeFactor(): number {
    const elapsedMs = this.options.now() - this.firstChunkAt
    return elapsedMs > 0 ? this.producedMs / elapsedMs : Infinity
  }

  private playHeld(): void {
    const held = this.held
    this.held = []
    this.heldMs = 0
    this.phase = 'playing'
    for (const piece of held) if (!this.schedule(piece)) return
  }

  private async playClip(message: Message | null | undefined): Promise<void> {
    const clip = message?.attachments?.find(isAudioAttachment)
    if (clip === undefined) return this.fail()
    this.phase = 'clip'
    this.claim()
    const generation = this.generation
    const stale = (): boolean => generation !== this.generation
    try {
      const data = await this.options.fetchClip(clip)
      if (stale()) return
      const decoded = await this.audio().decodeAudioData(data)
      if (stale()) return
      const sound = { samples: decoded.getChannelData(0), sampleRate: decoded.sampleRate }
      this.schedule({ buffer: decoded, duration: decoded.duration, sound })
    } catch {
      if (!stale()) this.fail()
    }
  }

  /** A chunk went missing or the totals disagree: the stream cannot be trusted, so the stored clip is played whole. */
  private fallBackToClip(): void {
    this.silence()
    this.heardBeforeClipMs = Math.max(this.heardBeforeClipMs, this.heardMs())
    this.scheduled = []
    this.phase = 'clip'
  }

  private schedule(piece: Piece): boolean {
    const context = this.audio()
    if (context.state !== 'running') {
      this.fail()
      return false
    }
    const source = context.createBufferSource()
    source.buffer = piece.buffer
    source.connect(context.destination)
    source.onended = () => this.pieceEnded(source)
    const startAt = Math.max(this.nextStart, context.currentTime + SCHEDULE_LEAD_S)
    source.start(startAt)
    this.nextStart = startAt + piece.duration
    this.scheduled.push({ startAt, duration: piece.duration })
    this.live.set(source, { startAt, sound: piece.sound })
    return true
  }

  private pieceEnded(source: Source): void {
    if (!this.live.delete(source) || this.live.size > 0) return
    if (this.replyDone) this.finish(true, 'idle')
    else this.phase = 'drained'
  }

  private hold(piece: Piece): void {
    this.held.push(piece)
    this.heldMs += piece.duration * 1000
  }

  private pieceOf(chunk: AudioChunkFrame): Piece {
    const samples = pcm16ToFloat(chunk.pcm16)
    const buffer = this.audio().createBuffer(1, samples.length, chunk.sampleRate)
    buffer.getChannelData(0).set(samples)
    this.arrivedChunks++
    this.arrivedSamples += samples.length
    this.producedMs += buffer.duration * 1000
    return { buffer, duration: buffer.duration, sound: { samples, sampleRate: chunk.sampleRate } }
  }

  /** Stops every source without it counting as the reply playing out, freezing what each piece had played. */
  private silence(): void {
    const now = this.context?.currentTime ?? 0
    this.scheduled = this.scheduled.map((piece) => ({ startAt: piece.startAt, duration: playedOf(piece, now) }))
    const live = [...this.live.keys()]
    this.live.clear()
    for (const source of live) source.stop()
    this.held = []
    this.heldMs = 0
    this.nextStart = 0
    this.generation++
  }

  private fail(): void {
    this.silence()
    this.finish(false, 'failed')
  }

  private claim(): void {
    if (this.active !== null) return
    this.active = this.replyId
    this.notify()
  }

  private finish(completed: boolean, phase: PlayerPhase): void {
    this.phase = phase
    this.active = null
    if (this.replyId !== null) this.outcome = { id: this.replyId, completed }
    this.notify()
  }

  private resetReading(): void {
    this.replyId = null
    this.replyDone = false
    this.rateChecked = false
    this.firstChunkAt = 0
    this.producedMs = 0
    this.arrivedChunks = 0
    this.arrivedSamples = 0
    this.scheduled = []
    this.heardBeforeClipMs = 0
  }

  private audio(): AudioContextLike {
    this.context ??= this.options.createContext()
    return this.context
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener()
  }
}

/** Seconds of a scheduled piece played by audio time `now`. */
function playedOf(piece: ScheduledPiece, now: number): number {
  return Math.min(Math.max(now - piece.startAt, 0), piece.duration)
}

/** The root mean square of the samples heard in the LEVEL_WINDOW_S before audio time `at`; 0 when none were. */
function rmsHeardAt(pieces: Iterable<SoundingPiece>, at: number): number {
  let squares = 0
  let count = 0
  for (const { startAt, sound } of pieces) {
    const from = Math.max(0, Math.floor((at - LEVEL_WINDOW_S - startAt) * sound.sampleRate))
    const to = Math.min(sound.samples.length, Math.floor((at - startAt) * sound.sampleRate))
    for (let i = from; i < to; i++) squares += sound.samples[i] * sound.samples[i]
    count += Math.max(0, to - from)
  }
  return count > 0 ? Math.sqrt(squares / count) : 0
}
