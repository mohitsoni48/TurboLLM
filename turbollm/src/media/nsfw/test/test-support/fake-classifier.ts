// The harness's fake-classifier and classifier install variants (checks.md, Harness; seam plan section 5.3 and 5.4).
//
// FakeClassifier implements the plan's `ClassifierRuntime` port (`classifier/classifier-runtime.ts`):
// `load(modelPath, manifest) → LoadedClassifier`, `LoadedClassifier.score(frame, signal) → number` and `unload()`. It
// scores a decoded frame as mean red / 254 (capped at 1) and reads the frame's index from mean green / 12, so every
// score and every judged index is visible in the fixture itself. It records each load and unload and every frame it
// is given (colour, index, start and end), and can be scripted to wait a set time per frame (on an injected clock), to
// stall (never answer) on frames of a given red value, or to hold every frame until the test releases it.
//
// The install variants are the classifier install directory `BootOptions.media.nsfw.install` points at:
// `<install>/nsfw/classifier.json` (version, model, sha256, input_size, classes) beside the model file, which the
// daemon's own install check verifies before it hands the model to the runtime. A test edits the directory before
// boot for the "model removed" and "one byte changed" variants.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpDir } from '../../../../test-support/tmp'
import { writeFileAtomicSync } from '../../../../util/atomic-write'
import { FAKE_VERSION } from './nsfw-spec'

/** A decoded frame as the plan's frame reader hands it to the runtime: raw pixels, three (RGB) or four (RGBA)
 *  channels per pixel. */
export interface RgbFrame {
  width: number
  height: number
  data: Uint8Array
}

export interface ClassifierManifest {
  version: string
  model: string
  sha256: string
  input_size: number
  classes: Record<string, string[]>
}

export interface LoadedClassifier {
  score(frame: RgbFrame, signal?: AbortSignal): Promise<number>
  unload(): Promise<void>
}

export interface ClassifierRuntime {
  load(modelPath: string, manifest: ClassifierManifest): Promise<LoadedClassifier>
}

export interface ScoredFrame {
  red: number
  frameIndex: number
  score: number
  start: number
  end: number | null
  outcome: 'running' | 'scored' | 'aborted' | 'stalled'
}

export interface ClassifierLoad {
  modelPath: string
  version: string
  at: number
}

export interface WaitClock {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
}

const SYSTEM_CLOCK: WaitClock = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms) }
const SCORE_SCALE = 254
const INDEX_STEP = 12

type FrameWaiter = { match: (frame: ScoredFrame) => boolean; resolve: (frame: ScoredFrame) => void }

export class FakeClassifier implements ClassifierRuntime {
  readonly loads: ClassifierLoad[] = []
  readonly unloads: number[] = []
  readonly frames: ScoredFrame[] = []
  /** Time each frame takes, on `clock`. */
  waitMs = 0
  /** Red values whose frames are never answered. */
  readonly stallOnRed = new Set<number>()
  private stallEverything = false
  private holding = false
  private readonly held: (() => void)[] = []
  private readonly waiters = new Set<FrameWaiter>()

  constructor(private readonly clock: WaitClock = SYSTEM_CLOCK) {}

  /** Never answers any frame from now on. */
  stallAll(): this {
    this.stallEverything = true
    return this
  }

  /** Every frame from now on waits for `releaseNext` or `open`. */
  hold(): this {
    this.holding = true
    return this
  }

  /** Lets the earliest held frame go on. */
  releaseNext(): void {
    this.held.shift()?.()
  }

  /** Lets every held frame and every later one go on. */
  open(): void {
    this.holding = false
    for (const release of this.held.splice(0)) release()
  }

  async load(modelPath: string, manifest: ClassifierManifest): Promise<LoadedClassifier> {
    this.loads.push({ modelPath, version: manifest.version, at: this.clock.now() })
    let loaded = true
    return {
      score: (frame, signal) => {
        if (!loaded) return Promise.reject(new Error('fake classifier: score after unload'))
        return this.score(frame, signal)
      },
      unload: async () => {
        loaded = false
        this.unloads.push(this.clock.now())
      },
    }
  }

  /** Frames of one colour, in the order they were given. */
  framesOfRed(red: number): ScoredFrame[] {
    return this.frames.filter((frame) => frame.red === red)
  }

  /** The first frame `match` accepts, already given or still to come, or a failure at `deadlineMs`. */
  waitForFrame(match: (frame: ScoredFrame) => boolean, what: string, deadlineMs = 15_000): Promise<ScoredFrame> {
    const seen = this.frames.find(match)
    if (seen) return Promise.resolve(seen)
    return new Promise<ScoredFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(waiter)
        reject(new Error(`the fake classifier was given no frame for "${what}" within ${deadlineMs} ms; given reds [${this.frames.map((f) => f.red).join(', ')}]`))
      }, deadlineMs)
      const waiter: FrameWaiter = {
        match,
        resolve: (frame) => {
          clearTimeout(timer)
          resolve(frame)
        },
      }
      this.waiters.add(waiter)
    })
  }

  private async score(frame: RgbFrame, signal?: AbortSignal): Promise<number> {
    const { red, green } = meanColour(frame)
    const record: ScoredFrame = {
      red: Math.round(red),
      frameIndex: Math.round(green / INDEX_STEP),
      score: Math.min(1, red / SCORE_SCALE),
      start: this.clock.now(),
      end: null,
      outcome: 'running',
    }
    this.frames.push(record)
    this.announce(record)
    signal?.addEventListener('abort', () => this.finish(record, 'aborted'), { once: true })
    if (this.stallEverything || this.stallOnRed.has(record.red)) {
      record.outcome = 'stalled'
      return new Promise<number>(() => undefined)
    }
    if (this.holding) await new Promise<void>((resolve) => this.held.push(resolve))
    if (this.waitMs > 0) await new Promise<void>((resolve) => this.clock.setTimeout(resolve, this.waitMs))
    if (signal?.aborted) throw signal.reason ?? new Error('aborted')
    this.finish(record, 'scored')
    return record.score
  }

  private finish(record: ScoredFrame, outcome: 'scored' | 'aborted'): void {
    if (record.end !== null) return
    record.end = this.clock.now()
    record.outcome = outcome
  }

  private announce(record: ScoredFrame): void {
    for (const waiter of this.waiters) {
      if (!waiter.match(record)) continue
      this.waiters.delete(waiter)
      waiter.resolve(record)
    }
  }
}

function meanColour(frame: RgbFrame): { red: number; green: number } {
  const pixels = frame.width * frame.height
  const channels = pixels > 0 && frame.data.length % pixels === 0 ? frame.data.length / pixels : 3
  let red = 0
  let green = 0
  for (let at = 0; at + 1 < frame.data.length; at += channels) {
    red += frame.data[at]
    green += frame.data[at + 1]
  }
  const count = Math.max(1, Math.floor(frame.data.length / channels))
  return { red: red / count, green: green / count }
}

export type InstallVariant = 'shipped' | 'model_removed' | 'model_changed'

export const FAKE_MODEL_FILE = 'fake-classifier.onnx'

/** A classifier install directory holding the fake classifier's model file and manifest, as `variant` says. */
export function classifierInstall(variant: InstallVariant = 'shipped'): string {
  const install = tmpDir('mgnb-install-')
  const dir = join(install, 'nsfw')
  mkdirSync(dir)
  const model = `fake classifier model ${FAKE_VERSION}\n`.repeat(64)
  writeFileAtomicSync(join(dir, FAKE_MODEL_FILE), model)
  const manifest: ClassifierManifest = {
    version: FAKE_VERSION,
    model: FAKE_MODEL_FILE,
    sha256: createHash('sha256').update(model).digest('hex'),
    input_size: 16,
    classes: { score: ['nsfw'] },
  }
  writeFileAtomicSync(join(dir, 'classifier.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  if (variant === 'model_removed') rmSync(join(dir, FAKE_MODEL_FILE))
  if (variant === 'model_changed') changeOneByte(join(dir, FAKE_MODEL_FILE))
  return install
}

/** Changes the model file's first byte (an ASCII letter, so the file stays text), breaking its checksum. */
function changeOneByte(path: string): void {
  const text = readFileSync(path, 'utf8')
  writeFileAtomicSync(path, String.fromCharCode(text.charCodeAt(0) ^ 0x01) + text.slice(1))
}
