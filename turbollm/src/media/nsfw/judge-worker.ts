// The judge worker of a media host (MGNB-C-101; plan section 2): one item at a time, apart from the generation queue,
// always the newest pending item judging is wanted for. It is woken by a new item, a setting change, a lease and the
// boot; it starts nothing while judging is not wanted and lets the item it runs finish. Each item's verdict is written
// once, after which the caller publishes and logs it. Past `value:mgnb.judge.timeout_s` (on the injected clock) the
// item becomes unchecked with reason `timeout` and the stalled classifier instance is dropped; a delete of the running
// item, and the daemon's stop, abandon it with nothing written.
import type { MediaClock } from '../clock'
import type { Acquired, ClassifierHolder } from './classifier/classifier-holder'
import { verdictOf } from './domain/frame-sampling'
import type { JudgedVerdict } from './domain/verdict'
import type { FrameReader } from './frames/frame-reader'
import type { JudgingWants } from './judging-wants'
import type { PendingItem, VerdictRepository } from './verdict-repository'

export interface JudgeWorkerDeps {
  repo: VerdictRepository
  wants: JudgingWants
  /** Where an item's stored file is, or null when it is not in place. */
  storedPath(mediaId: string): string | null
  frames: FrameReader
  classifier: ClassifierHolder
  clock: MediaClock
  timeoutMs: number
  /** A verdict was written: it is published and logged. */
  judged(item: PendingItem, judged: JudgedVerdict, durationMs: number): void
  warn(line: string): void
}

/** Why an item's judging was abandoned before it finished. */
class Abandoned extends Error {
  constructor(readonly why: 'timeout' | 'deleted' | 'stopped') {
    super(`judging abandoned: ${why}`)
  }
}

type Outcome = Omit<JudgedVerdict, 'judgedAt'>

export class JudgeWorker {
  private running = false
  private stopped = false
  private current: { id: string; run: AbortController } | null = null

  constructor(private readonly deps: JudgeWorkerDeps) {}

  /** Starts judging when it is not already running; it then takes items until none is wanted. */
  wake(): void {
    if (this.running || this.stopped) return
    this.running = true
    this.drain().catch((error: unknown) => {
      this.running = false
      this.deps.warn(`[media] nsfw judging stopped: ${error instanceof Error ? error.message : String(error)}`)
    })
  }

  /** The item was deleted: when it is being judged now, judging stops and nothing is written. */
  deleted(mediaId: string): void {
    if (this.current?.id === mediaId) this.current.run.abort(new Abandoned('deleted'))
  }

  stop(): void {
    this.stopped = true
    this.current?.run.abort(new Abandoned('stopped'))
    this.deps.classifier.stop()
  }

  private async drain(): Promise<void> {
    for (let item = this.next(); item; item = this.next()) await this.judge(item)
    this.running = false
    if (!this.stopped) this.deps.classifier.idle()
  }

  private next(): PendingItem | null {
    if (this.stopped || !this.deps.wants.isWanted()) return null
    return this.deps.repo.newestPending(this.deps.wants.items())
  }

  private async judge(item: PendingItem): Promise<void> {
    const { clock } = this.deps
    const started = clock.now()
    const run = new AbortController()
    this.current = { id: item.id, run }
    const timer = clock.setTimeout(() => run.abort(new Abandoned('timeout')), this.deps.timeoutMs)
    try {
      const outcome = await this.outcomeOf(item, run.signal)
      if (!outcome || this.stopped) return
      const judged = { ...outcome, judgedAt: clock.now() }
      if (this.deps.repo.writeFinal(item.id, judged)) this.deps.judged(item, judged, clock.now() - started)
    } finally {
      clock.clearTimeout(timer)
      this.current = null
    }
  }

  /** The item's verdict, or null when its judging was abandoned with nothing to write. */
  private async outcomeOf(item: PendingItem, signal: AbortSignal): Promise<Outcome | null> {
    let version: string | null = null
    try {
      const acquired = await abortable(this.deps.classifier.acquire(), signal)
      version = acquired.version
      if (acquired.kind === 'unavailable') return { verdict: 'unchecked', reason: 'classifier_unavailable', classifierVersion: version }
      const scores = await this.scores(item, acquired, signal)
      return { ...verdictOf(scores), classifierVersion: version }
    } catch (error) {
      return this.afterFailure(error, version)
    }
  }

  private async scores(item: PendingItem, acquired: Extract<Acquired, { kind: 'ready' }>, signal: AbortSignal): Promise<(number | null)[]> {
    const path = this.deps.storedPath(item.id)
    if (!path) return [null]
    const frames = await abortable(this.deps.frames.read(path, item.mediaType, acquired.inputSize, signal), signal)
    const scores: (number | null)[] = []
    for (const frame of frames) scores.push(frame ? await abortable(acquired.classifier.score(frame, signal), signal) : null)
    return scores
  }

  private afterFailure(error: unknown, version: string | null): Outcome | null {
    const why = error instanceof Abandoned ? error.why : null
    if (why === 'deleted' || why === 'stopped') return null
    this.deps.classifier.drop()
    if (why === 'timeout') return { verdict: 'unchecked', reason: 'timeout', classifierVersion: version }
    this.deps.warn(`[media] nsfw classifier failed: ${error instanceof Error ? error.message : String(error)}`)
    return { verdict: 'unchecked', reason: 'classifier_unavailable', classifierVersion: version }
  }
}

/** `work`, or the signal's reason as soon as it aborts. */
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}
