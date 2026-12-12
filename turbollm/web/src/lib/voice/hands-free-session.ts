// The open microphone and the speech worker for one voice conversation, as one non-React object (the ChatSession
// precedent, ADR-260). It knows nothing about chats or replies: it reports when speech starts, hands over each finished
// utterance as a WAV clip, and takes the controller's gate and buffer commands.
//
// Over a reply being read the gate is `barge-in`: the worker is first told how speech is told from the reply's echo
// for the user's profile on this browser (arch §1.5), and while the reply plays it learns that echo's level.
//
// Microphone blocks go from the audio thread straight to the worker through a MessageChannel; the page keeps only an
// analyser for the level display. When no worker can be made, `degraded('worker')` tells the caller to use the
// dictation recorder instead (arch §1.4 fallback 3), and the microphone is not opened here.
import type { EchoProfile } from './echo-policy'
import { MicSession, type MicSessionOptions } from './mic-session'
import { micErrorFor, type MicError, type VoiceClip } from './recorder'
import {
  parseFromWorker, type BargeInProfile, type FromWorker, type MicGate, type ToWorker, type TurnKind, type VadKind,
  type VoiceAssets,
} from './vad/protocol'

export interface HandsFreeEvents {
  speechStart(at: number): void
  turnEnd(clip: VoiceClip, speechMs: number): void
  clipEmpty(): void
  degraded(what: 'vad' | 'turn-model' | 'worker'): void
  failure(e: MicError): void
}

/** The microphone as the session uses it; MicSession in the app, a fake in tests. */
export interface HandsFreeMic {
  readonly sampleRate: number
  analyser(): AnalyserNode
  close(): void
}

export interface HandsFreeDeps {
  createWorker?: () => Worker
  openMic?: (opts: MicSessionOptions) => Promise<HandsFreeMic>
  /** The bundled asset URLs; loaded with loadAssets on start when absent (PG-12: tests pass them). */
  assets?: VoiceAssets
  /** Where the asset URLs come from when `assets` is absent: assets.ts, imported only now. */
  loadAssets?: () => Promise<VoiceAssets>
  /** How long a pause Smart Turn calls incomplete may last before the turn ends anyway. */
  patienceMs?: number
  /** How speech over a reply is told from its echo, for a profile on this browser (echo-policy.ts). Absent: never
   *  (outcome C, the conservative default of ADR-464). */
  bargeInProfile?: (profile: EchoProfile) => BargeInProfile
}

export interface HandsFreeHealth {
  vad: VadKind
  turn: TurnKind
  /** Speech can interrupt a reply: the worker runs, on Silero (the energy detector cannot tell the reply's voice). */
  bargeIn: boolean
}

const DEFAULT_PATIENCE_MS = 3000
const CLIP_SAMPLES_PER_MS = 16
const WAV_HEADER_BYTES = 44

export class HandsFreeSession {
  private worker: Worker | null = null
  private mic: HandsFreeMic | null = null
  private stopped = false
  private state: Omit<HandsFreeHealth, 'bargeIn'> = { vad: 'silero', turn: 'smart-turn' }
  /** The worker said it is ready, and has not been let go since. */
  private ready = false
  /** The profile whose barge-in rule the worker has; it keeps it, so it is sent again only when it changes. */
  private sentProfile: EchoProfile | null = null

  constructor(
    private readonly events: HandsFreeEvents,
    private readonly deps: HandsFreeDeps = {},
  ) {}

  /** Call from the tap: opens the microphone and starts the worker. */
  async start(): Promise<void> {
    const worker = this.createWorker()
    if (!worker) return
    // A module worker that cannot load says so by an error event, at once: listen before anything is awaited.
    worker.onmessage = (event: MessageEvent) => this.hear(parseFromWorker(event.data))
    worker.onerror = () => this.workerFailed()
    const channel = new MessageChannel()
    const mic = await this.openMic(channel.port1)
    if (!mic || this.stopped) {
      mic?.close()
      closePorts(channel)
      return
    }
    this.mic = mic
    const assets = await this.assets()
    if (!assets || this.stopped) {
      closePorts(channel)
      return
    }
    const patienceMs = this.deps.patienceMs ?? DEFAULT_PATIENCE_MS
    this.post({ type: 'init', assets, sampleRate: mic.sampleRate, patienceMs }, [channel.port2])
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    this.ready = false
    this.post({ type: 'dispose' })
    this.worker?.terminate()
    this.worker = null
    this.mic?.close()
    this.mic = null
  }

  /** [profile] is what the user chose (speakers, the default, or headphones); it matters only at `barge-in`. */
  setGate(gate: MicGate, profile: EchoProfile = 'speakers'): void {
    if (gate === 'barge-in') this.sendProfile(profile)
    this.post({ type: 'gate', gate })
  }

  /** A reply is being read aloud and not ducked: the worker learns its echo meanwhile. */
  reading(on: boolean): void {
    this.post({ type: 'reading', on })
  }

  commit(): void {
    this.post({ type: 'commit' })
  }

  discard(): void {
    this.post({ type: 'discard' })
  }

  resumeCapture(): void {
    this.post({ type: 'resumeCapture' })
  }

  /** What was heard over a held reply is the user's own turn now (they tapped): its end is judged as usual. */
  ownTurn(): void {
    this.post({ type: 'ownTurn' })
  }

  /** Words were heard in the cut-in over a held reply: the same utterance goes on as the user's turn, to its judged end. */
  continueTurn(): void {
    this.post({ type: 'continueTurn' })
  }

  forceTurnEnd(): void {
    this.post({ type: 'forceTurnEnd' })
  }

  /** The microphone's level for the overlay, while the session runs. */
  level(): AnalyserNode | null {
    return this.mic?.analyser() ?? null
  }

  health(): HandsFreeHealth {
    return { ...this.state, bargeIn: this.ready && this.state.vad === 'silero' }
  }

  private sendProfile(profile: EchoProfile): void {
    if (profile === this.sentProfile) return
    this.sentProfile = profile
    const rule = (this.deps.bargeInProfile ?? neverOverAReply)(profile)
    this.post({ type: 'profile', ...rule })
  }

  /** The asset URLs, or null after falling back: a stale page's lazy chunk answers with the app's page and fails. */
  private async assets(): Promise<VoiceAssets | null> {
    if (this.deps.assets) return this.deps.assets
    try {
      return await (this.deps.loadAssets ?? bundledAssets)()
    } catch {
      this.workerFailed()
      return null
    }
  }

  private createWorker(): Worker | null {
    try {
      this.worker = (this.deps.createWorker ?? defaultWorker)()
      return this.worker
    } catch {
      this.events.degraded('worker')
      return null
    }
  }

  private async openMic(frames: MessagePort): Promise<HandsFreeMic | null> {
    try {
      return await (this.deps.openMic ?? MicSession.open)({ onFrames: frames })
    } catch (e) {
      this.stop()
      this.events.failure(micErrorFor(e))
      return null
    }
  }

  private hear(message: FromWorker | null): void {
    if (!message || this.stopped) return
    switch (message.type) {
      case 'ready':
        this.state = { vad: message.vad, turn: message.turn }
        this.ready = true
        this.logHealth()
        return
      case 'degraded':
        this.state = message.what === 'vad' ? { ...this.state, vad: 'energy' } : { ...this.state, turn: 'silence' }
        this.logHealth()
        this.events.degraded(message.what)
        return
      case 'speech-start':
        this.events.speechStart(message.at)
        return
      case 'turn-end':
        this.events.turnEnd(clipOf(message.clip), message.speechMs)
        return
      case 'clip-empty':
        this.events.clipEmpty()
        return
      case 'stats':
        return
    }
  }

  /** One console line naming what runs, so a fallback that engaged by accident shows (P2-L, H-06, E-08, E-09). */
  private logHealth(): void {
    console.info(`[voice] speech detection: vad=${this.state.vad} turn=${this.state.turn}`)
  }

  private workerFailed(): void {
    if (this.stopped) return
    this.stop()
    this.events.degraded('worker')
  }

  private post(message: ToWorker, transfer: Transferable[] = []): void {
    this.worker?.postMessage(message, transfer)
  }
}

function neverOverAReply(profile: EchoProfile): BargeInProfile {
  return { profile, outcome: 'C', marginDb: 0, duckMinMs: 0 }
}

async function bundledAssets(): Promise<VoiceAssets> {
  return (await import('./vad/assets')).bundledVoiceAssets()
}

function defaultWorker(): Worker {
  return new Worker(new URL('./vad/voice-worker.ts', import.meta.url), { type: 'module' })
}

function closePorts(channel: MessageChannel): void {
  channel.port1.close()
  channel.port2.close()
}

function clipOf(wav: ArrayBuffer): VoiceClip {
  const samples = (wav.byteLength - WAV_HEADER_BYTES) / 2
  return { blob: new Blob([wav], { type: 'audio/wav' }), durationMs: samples / CLIP_SAMPLES_PER_MS }
}
