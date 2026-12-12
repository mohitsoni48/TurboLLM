// The open microphone and the speech worker for one voice conversation, as one non-React object (the ChatSession
// precedent, ADR-260). It knows nothing about chats or replies: it reports when speech starts, hands over each finished
// utterance as a WAV clip, and takes the controller's gate and buffer commands.
//
// Microphone blocks go from the audio thread straight to the worker through a MessageChannel; the page keeps only an
// analyser for the level display. When no worker can be made, `degraded('worker')` tells the caller to use the
// dictation recorder instead (arch §1.4 fallback 3), and the microphone is not opened here.
import { MicSession, type MicSessionOptions } from './mic-session'
import { micErrorFor, type MicError, type VoiceClip } from './recorder'
import { parseFromWorker, type FromWorker, type MicGate, type ToWorker, type TurnKind, type VadKind, type VoiceAssets } from './vad/protocol'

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
  /** The bundled asset URLs; loaded from assets.ts on start when absent (PG-12: tests always pass them). */
  assets?: VoiceAssets
  /** How long a pause Smart Turn calls incomplete may last before the turn ends anyway. */
  patienceMs?: number
}

export interface HandsFreeHealth {
  vad: VadKind
  turn: TurnKind
}

const DEFAULT_PATIENCE_MS = 3000
const CLIP_SAMPLES_PER_MS = 16
const WAV_HEADER_BYTES = 44

export class HandsFreeSession {
  private worker: Worker | null = null
  private mic: HandsFreeMic | null = null
  private stopped = false
  private state: HandsFreeHealth = { vad: 'silero', turn: 'smart-turn' }

  constructor(
    private readonly events: HandsFreeEvents,
    private readonly deps: HandsFreeDeps = {},
  ) {}

  /** Call from the tap: opens the microphone and starts the worker. */
  async start(): Promise<void> {
    const worker = this.createWorker()
    if (!worker) return
    const channel = new MessageChannel()
    const mic = await this.openMic(channel.port1)
    if (!mic || this.stopped) {
      mic?.close()
      closePorts(channel)
      return
    }
    this.mic = mic
    const assets = this.deps.assets ?? (await import('./vad/assets')).bundledVoiceAssets()
    if (this.stopped) {
      closePorts(channel)
      return
    }
    worker.onmessage = (event: MessageEvent) => this.hear(parseFromWorker(event.data))
    worker.onerror = () => this.workerFailed()
    const patienceMs = this.deps.patienceMs ?? DEFAULT_PATIENCE_MS
    this.post({ type: 'init', assets, sampleRate: mic.sampleRate, patienceMs }, [channel.port2])
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    this.post({ type: 'dispose' })
    this.worker?.terminate()
    this.worker = null
    this.mic?.close()
    this.mic = null
  }

  setGate(gate: MicGate): void {
    this.post({ type: 'gate', gate })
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

  forceTurnEnd(): void {
    this.post({ type: 'forceTurnEnd' })
  }

  /** The microphone's level for the overlay, while the session runs. */
  level(): AnalyserNode | null {
    return this.mic?.analyser() ?? null
  }

  health(): HandsFreeHealth {
    return { ...this.state }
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
        return
      case 'degraded':
        this.state = message.what === 'vad' ? { ...this.state, vad: 'energy' } : { ...this.state, turn: 'silence' }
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

  private workerFailed(): void {
    if (this.stopped) return
    this.stop()
    this.events.degraded('worker')
  }

  private post(message: ToWorker, transfer: Transferable[] = []): void {
    this.worker?.postMessage(message, transfer)
  }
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
