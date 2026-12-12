// Everything the speech worker does, outside a Worker so it can be tested: microphone blocks in (at the device rate),
// detection events and finished utterance clips out.
//
// Blocks are resampled to 16 kHz and cut into 32 ms frames. Each frame gets a speech probability from Silero, or from
// the energy detector when Silero could not load; the TurnDetector turns those into speech start and end of turn, and
// asks Smart Turn about each pause unless it could not load or has proved too slow (fallback 2). Frames are processed
// strictly one after another.
//
// The utterance clip starts PRE_ROLL_MS before the speech and grows until the turn ends. It is cleared only by
// `commit` or `discard`: speech after an end (or `resumeCapture`) appends to it, so a turn that ended too early is
// sent whole the next time. While the gate is closed, frames are dropped before detection and nothing is captured.
// A gate change drops the utterance under way, except the page's answer to a speech start over a reply (barge-in to
// open), which hears that same utterance out: the reply is held for it until the page commits or discards it, moves
// the gate again, or makes it the user's own turn (a tap, `ownTurn`), and meanwhile its turn ends on a short silence,
// unjudged (the page judges the words). Words in it take that end back (`continueTurn`): the same utterance goes on
// from its pause, its end judged, and is sent whole.
// While it is at barge-in (a reply is being read), speech starts only by the profile's rule (arch §1.5): outcome A
// after duckMinMs, B also only on frames the margin over the echo floor learned while the reading plays, C never; the
// energy detector cannot tell the reply's voice from the user's, so on it speech never starts either.
import { CLIP_SAMPLE_RATE, Downsampler, concatSamples, encodeWav } from '../pcm'
import { MAX_RECORDING_MS } from '../recorder'
import { ENERGY_LAG_MS, ENERGY_SILENCE_MS, ENERGY_START_MS, EnergyFallback } from './energy-fallback'
import type { BargeInProfile, FromWorker, MicGate, ToWorker, TurnKind, VadKind, VoiceAssets } from './protocol'
import { DEFAULT_START_MS, EchoFloor, TurnDetector, type EndRule, type StartRule, type TurnEvent } from './turn-detector'

/** A Smart Turn whose first answers take longer than this (median of three) is dropped for the silence rule. */
export const SMART_TURN_MAX_MS = 400
const SLOW_TURN_SAMPLE = 3
const FRAME_SAMPLES = 512
const SAMPLES_PER_MS = CLIP_SAMPLE_RATE / 1000
/** The longest utterance, however many times it was resumed (E-19, ADR-485 clip limits). */
const MAX_UTTERANCE_SAMPLES = MAX_RECORDING_MS * (CLIP_SAMPLE_RATE / 1000)
/** How much audio is kept before a speech start, for the pre-roll: comfortably more than PRE_ROLL_MS + startMs. */
const HISTORY_SAMPLES = 2 * CLIP_SAMPLE_RATE

export interface SpeechModel {
  speechProbability(frame: Float32Array): Promise<number>
  reset(): void
}

export interface TurnModel {
  completeProbability(utterance: Float32Array): Promise<number>
}

export interface VoiceWorkerDeps {
  post(message: FromWorker, transfer?: Transferable[]): void
  loadVad(assets: VoiceAssets): Promise<SpeechModel>
  loadTurnModel(assets: VoiceAssets): Promise<TurnModel>
  /** Milliseconds, for timing the models. */
  now(): number
}

export class VoiceWorkerCore {
  private queue: Promise<void> = Promise.resolve()
  private downsampler: Downsampler | null = null
  private pending: Float32Array = new Float32Array(0)
  private vad: SpeechModel | null = null
  private energy = new EnergyFallback(CLIP_SAMPLE_RATE)
  private turnModel: TurnModel | null = null
  private turns: TurnDetector | null = null
  private patienceMs = 0
  private gate: MicGate = 'open'
  /** How speech over a reply starts; none yet: never (the conservative default, ADR-464). */
  private profile: BargeInProfile | null = null
  /** The reply is held to hear the user's speech over it out: their turn ends on a short silence (e2e F-C). */
  private replyHeld = false
  /** A reply is being read and not ducked: what the mic hears is its echo. */
  private reading = false
  private readonly echoFloor = new EchoFloor()
  /** 16 kHz samples heard since init: the clock every `at` is measured on. */
  private heard = 0
  private readonly history = new AudioHistory(HISTORY_SAMPLES)
  private utterance: Float32Array[] = []
  private utteranceSamples = 0
  private utteranceEnd = 0
  /** Where the utterance stood when its turn last ended: what a retraction after a resume must keep. */
  private ended: { pieces: number; speechMs: number } | null = null
  private capturing = false
  private readonly turnTimes: number[] = []
  private lastTurnMs: number | null = null
  private vadMsSinceStats = 0
  private framesSinceStats = 0
  private readonly degradedParts = new Set<string>()
  private disposed = false

  constructor(private readonly deps: VoiceWorkerDeps) {}

  handle(message: ToWorker): void {
    switch (message.type) {
      case 'init':
        this.queue = this.init(message.assets, message.sampleRate, message.patienceMs)
        return
      case 'gate':
        this.enqueue(() => this.setGate(message.gate))
        return
      case 'profile':
        this.enqueue(() => this.setProfile(message))
        return
      case 'reading':
        this.enqueue(() => { this.reading = message.on })
        return
      case 'commit':
      case 'discard':
        this.enqueue(() => this.clearUtterance())
        return
      case 'resumeCapture':
        this.enqueue(() => this.resumeCapture())
        return
      case 'ownTurn':
        this.enqueue(() => this.releaseReply())
        return
      case 'continueTurn':
        this.enqueue(() => this.continueTurn())
        return
      case 'forceTurnEnd':
        this.enqueue(() => this.forceTurnEnd())
        return
      case 'dispose':
        this.disposed = true
        return
    }
  }

  /** A block of microphone samples at the device rate. */
  pushBlock(block: Float32Array): void {
    this.enqueue(() => this.hearBlock(block))
  }

  private enqueue(step: () => void | Promise<void>): void {
    this.queue = this.queue.then(() => (this.disposed ? undefined : step()))
  }

  private async init(assets: VoiceAssets, sampleRate: number, patienceMs: number): Promise<void> {
    this.downsampler = new Downsampler(sampleRate, CLIP_SAMPLE_RATE)
    this.patienceMs = patienceMs
    this.vad = await this.deps.loadVad(assets).catch(() => this.degrade('vad', null))
    this.turnModel = await this.deps.loadTurnModel(assets).catch(() => this.degrade('turn-model', null))
    this.turns = this.newTurnDetector()
    this.deps.post({ type: 'ready', vad: this.vadKind(), turn: this.turnKind() })
  }

  private vadKind(): VadKind {
    return this.vad ? 'silero' : 'energy'
  }

  private turnKind(): TurnKind {
    return this.turnModel ? 'smart-turn' : 'silence'
  }

  private newTurnDetector(): TurnDetector {
    const detector = this.detectorForVad()
    detector.setStartRule(this.startRule())
    detector.setEndRule(this.endRule())
    return detector
  }

  private detectorForVad(): TurnDetector {
    const onEvent = (event: TurnEvent): void => this.onTurnEvent(event)
    const askTurn = this.turnModel ? () => this.askTurnModel() : undefined
    if (this.vad) return new TurnDetector({ onEvent, askTurn, patienceMs: this.patienceMs })
    // Energy detection (founder ruling on X-8, arch §2.12): the silence that ends a turn is the patience setting, never
    // under ENERGY_SILENCE_MS. The energy probability drops ENERGY_LAG_MS into the quiet, so the detector waits the rest.
    const wait = Math.max(ENERGY_SILENCE_MS, this.patienceMs) - ENERGY_LAG_MS
    return new TurnDetector({ onEvent, askTurn, startMs: ENERGY_START_MS, patienceMs: wait, fallbackSilenceMs: wait })
  }

  private startRule(): StartRule {
    if (this.gate !== 'barge-in') return { startMs: this.vad ? DEFAULT_START_MS : ENERGY_START_MS }
    const profile = this.profile
    if (!profile || !this.vad || profile.outcome === 'C') return 'never'
    if (profile.outcome === 'A') return { startMs: profile.duckMinMs }
    return { startMs: profile.duckMinMs, echoGate: { floor: this.echoFloor, marginDb: profile.marginDb } }
  }

  private endRule(): EndRule {
    return this.replyHeld ? 'short-silence' : 'judged'
  }

  private async hearBlock(block: Float32Array): Promise<void> {
    if (this.gate === 'closed' || !this.downsampler) return
    this.pending = concatSamples([this.pending, this.downsampler.push(block)])
    while (this.pending.length >= FRAME_SAMPLES) {
      const frame = this.pending.slice(0, FRAME_SAMPLES)
      this.pending = this.pending.slice(FRAME_SAMPLES)
      await this.hearFrame(frame)
    }
  }

  private async hearFrame(frame: Float32Array): Promise<void> {
    this.history.append(frame, this.heard)
    this.heard += frame.length
    if (this.capturing) this.appendToUtterance(frame)
    if (this.capturing && this.utteranceFull()) {
      this.turns?.reset()
      this.endTurn(this.heard / SAMPLES_PER_MS, this.utteranceSamples / SAMPLES_PER_MS)
      return
    }
    const { prob, rms, retracted } = await this.frameSpeech(frame)
    if (retracted) this.retractSpeech()
    // The user's own speech, once it is being captured, is not the reply's echo.
    if (this.reading && !this.capturing) this.echoFloor.hear(rms)
    this.turns?.push({ prob, rms, at: this.heard / SAMPLES_PER_MS })
  }

  private async frameSpeech(frame: Float32Array): Promise<{ prob: number; rms: number; retracted: boolean }> {
    const energy = this.energy.push(frame)
    if (!this.vad) return energy
    const start = this.deps.now()
    const prob = await this.vad.speechProbability(frame).catch(() => {
      this.vad = this.degrade('vad', null)
      this.turns = this.newTurnDetector()
      return energy.prob
    })
    this.vadMsSinceStats += this.deps.now() - start
    this.framesSinceStats++
    return { prob, rms: energy.rms, retracted: false }
  }

  private onTurnEvent(event: TurnEvent): void {
    // An utterance at the longest a clip may be takes no more speech: it was sent whole, and stays the turn.
    if (event.type === 'speech-start') { if (!this.utteranceFull()) this.startOrResumeUtterance(event.at, event.clipFrom) }
    else if (event.type === 'turn-end') { if (this.capturing) this.endTurn(event.at, event.speechMs) }
    else this.turnModel = this.degrade('turn-model', null)
  }

  private utteranceFull(): boolean {
    return this.utteranceSamples >= MAX_UTTERANCE_SAMPLES
  }

  private startOrResumeUtterance(at: number, clipFrom: number): void {
    if (!this.capturing) {
      const from = Math.max(clipFrom * SAMPLES_PER_MS, this.utterance.length ? this.utteranceEnd : 0)
      for (const piece of this.history.since(from)) this.appendToUtterance(piece)
      this.capturing = true
    }
    this.deps.post({ type: 'speech-start', at })
  }

  private endTurn(at: number, speechMs: number): void {
    this.capturing = false
    this.energy.reset()
    const wav = encodeWav(concatSamples(this.utterance), CLIP_SAMPLE_RATE)
    const clip = wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength) as ArrayBuffer
    this.deps.post({ type: 'turn-end', clip, speechMs, at }, [clip])
    this.ended = { pieces: this.utterance.length, speechMs }
    this.postStats()
  }

  private async askTurnModel(): Promise<number> {
    const model = this.turnModel
    if (!model) throw new Error('no turn model')
    const start = this.deps.now()
    const probability = await model.completeProbability(concatSamples(this.utterance))
    this.lastTurnMs = this.deps.now() - start
    this.noteTurnTime(this.lastTurnMs)
    return probability
  }

  /** Fallback 2: a Smart Turn whose first answers are too slow would hold every turn up; the silence rule is faster. */
  private noteTurnTime(ms: number): void {
    if (this.turnTimes.length >= SLOW_TURN_SAMPLE) return
    this.turnTimes.push(ms)
    if (this.turnTimes.length === SLOW_TURN_SAMPLE && median(this.turnTimes) > SMART_TURN_MAX_MS) {
      this.turnModel = null
      this.turns?.dropTurnModel()
      this.degrade('turn-model', null)
    }
  }

  /** The energy detector took back what it heard as speech (a steady noise). Only what came after the last turn end
   *  goes: a turn that already ended is the user's and is sent again whole; with none, the clip was empty. */
  private retractSpeech(): void {
    const hadSpeech = this.capturing
    this.capturing = false
    this.turns?.reset()
    const ended = this.ended
    if (ended) {
      this.keepUtterance(ended.pieces)
      if (hadSpeech) this.endTurn(this.heard / SAMPLES_PER_MS, ended.speechMs)
      return
    }
    this.keepUtterance(0)
    if (hadSpeech) this.deps.post({ type: 'clip-empty' })
  }

  private forceTurnEnd(): void {
    this.turns?.reset()
    if (this.utterance.length === 0) {
      this.deps.post({ type: 'clip-empty' })
      return
    }
    this.endTurn(this.heard / SAMPLES_PER_MS, 0)
  }

  private resumeCapture(): void {
    if (this.utterance.length > 0 && !this.utteranceFull()) this.capturing = true
  }

  /** Words were heard in the cut-in a short end sent to the page (review CR-2): it goes on as the user's own turn, from
   *  the pause it ended in and with the audio heard since, its end judged. Speech that already started again is that
   *  same utterance growing. A detector that cannot take the end back (rebuilt since, or the clip is full) leaves the
   *  clip so far as the turn. */
  private continueTurn(): void {
    this.releaseReply()
    if (this.capturing || this.utterance.length === 0) return
    if (!this.utteranceFull()) this.catchUpUtterance()
    if (this.utteranceFull() || !this.turns?.resumeEndedUtterance()) {
      this.endTurn(this.heard / SAMPLES_PER_MS, this.ended?.speechMs ?? 0)
      return
    }
    this.capturing = true
  }

  /** The audio heard since the utterance last grew. */
  private catchUpUtterance(): void {
    for (const piece of this.history.since(this.utteranceEnd)) this.appendToUtterance(piece)
  }

  private setGate(gate: MicGate): void {
    if (gate === this.gate) return
    const hearingTheUserOut = this.gate === 'barge-in' && gate === 'open' && this.capturing
    this.gate = gate
    if (hearingTheUserOut) this.holdReply()
    else this.dropTheUtteranceInProgress()
    this.turns?.setStartRule(this.startRule())
  }

  private holdReply(): void {
    this.replyHeld = true
    this.turns?.setEndRule(this.endRule())
  }

  private releaseReply(): void {
    this.replyHeld = false
    this.turns?.setEndRule(this.endRule())
  }

  /** Any gate change but the duck's (barge-in to open while the user is heard): what was being heard belongs to the
   *  phase that ended. The duck's keeps it, so the cut-in ends as one turn, its speech counted from its first start. */
  private dropTheUtteranceInProgress(): void {
    this.releaseReply()
    this.capturing = false
    this.pending = new Float32Array(0)
    this.vad?.reset()
    this.energy.reset()
    this.turns?.reset()
  }

  private setProfile(profile: BargeInProfile): void {
    this.profile = profile
    this.turns?.setStartRule(this.startRule())
  }

  private clearUtterance(): void {
    this.releaseReply()
    this.keepUtterance(0)
    this.ended = null
    this.capturing = false
    this.vad?.reset()
    this.energy.reset()
    this.turns?.reset()
  }

  private appendToUtterance(samples: Float32Array): void {
    this.utterance.push(samples)
    this.utteranceSamples += samples.length
    this.utteranceEnd = this.heard
  }

  /** Cut the utterance back to its first [pieces]. */
  private keepUtterance(pieces: number): void {
    this.utterance = this.utterance.slice(0, pieces)
    this.utteranceSamples = this.utterance.reduce((sum, piece) => sum + piece.length, 0)
  }

  private postStats(): void {
    const vadMs = this.framesSinceStats ? this.vadMsSinceStats / this.framesSinceStats : 0
    this.deps.post({ type: 'stats', vadMs, turnMs: this.lastTurnMs })
    this.vadMsSinceStats = 0
    this.framesSinceStats = 0
  }

  /** Posts `degraded` once per part, and answers [value] so a failed load can be written as `.catch(...)`. */
  private degrade<T>(what: 'vad' | 'turn-model', value: T): T {
    if (!this.degradedParts.has(what)) {
      this.degradedParts.add(what)
      this.deps.post({ type: 'degraded', what })
    }
    return value
  }
}

/** The last [capacity] samples heard, each frame stored with the sample index it started at. */
class AudioHistory {
  private frames: Array<{ start: number; samples: Float32Array }> = []

  constructor(private readonly capacity: number) {}

  append(samples: Float32Array, start: number): void {
    this.frames.push({ start, samples })
    const oldestKept = start + samples.length - this.capacity
    while (this.frames.length > 0 && this.frames[0].start + this.frames[0].samples.length <= oldestKept) this.frames.shift()
  }

  /** The audio from sample index [from] on, as pieces. */
  since(from: number): Float32Array[] {
    return this.frames
      .filter(({ start, samples }) => start + samples.length > from)
      .map(({ start, samples }) => (start >= from ? samples : samples.subarray(from - start)))
  }
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}
