// The pending reload of MGEN-C-116: the one record of the model a render unloaded, with its load options, from that
// unload until the model (or the load the user asked for meanwhile) runs, the user's own load replaces it, or its
// failure is reported. Pure: the ComfyUI guard's reload unit feeds it the holder count, each attempt's outcome and the
// user's actions, and carries out the effects it returns. Vector `mgen_pending_reload` drives this class directly.

/** A model to load again: its name as the log and the notice show it, and its load options. */
export interface ReloadTarget<O> {
  model: string
  options: O
}

export type AttemptResult = 'loaded' | 'refused' | 'failed'

export type PendingReloadOp<O> =
  /** A holder acquired the GPU; `holders` is the count after it, `unloaded` what its unload stopped (null: nothing). */
  | { op: 'acquire'; holders: number; unloaded: ReloadTarget<O> | null }
  /** A holder released the GPU; `holders` is the count after it. */
  | { op: 'release'; holders: number }
  /** How the attempt under way ended. `reason` names a failure, or why a refused attempt was refused. */
  | { op: 'outcome'; result: AttemptResult; reason?: string }
  /** A load the user asked for while the GPU is held: it takes the place of the reload. */
  | ({ op: 'user_load' } & ReloadTarget<O>)
  /** The notice's load again: the failed model with its options, waiting for the hold when one remains. */
  | { op: 'load_again' }
  | { op: 'dismiss' }
  /** The user's own load ran in place of the attempt under way (another start got there first). */
  | { op: 'replaced' }

export type PendingReloadEffect<O> =
  | ({ kind: 'start' } & ReloadTarget<O>)
  | { kind: 'log'; line: 'announce' | 'loaded' | 'refused' | 'failed'; model: string; reason?: string }
  | ({ kind: 'report_failure'; reason: string } & ReloadTarget<O>)
  | { kind: 'clear_notice' }

export type ReloadFailure<O> = ReloadTarget<O> & { reason: string }

/** Why a refused attempt is kept: a hold was in place again when it reached the load block or the spawn. */
export const REFUSED_HELD = 'the GPU is held again'

type Phase = 'waiting' | 'loading'

export class PendingReload<O> {
  private target: ReloadTarget<O> | null = null
  private phase: Phase | null = null
  private holders = 0
  private reported: ReloadFailure<O> | null = null

  apply(op: PendingReloadOp<O>): PendingReloadEffect<O>[] {
    switch (op.op) {
      case 'acquire':
        return this.acquired(op.holders, op.unloaded)
      case 'release':
        this.holders = op.holders
        return this.startIfFree([])
      case 'outcome':
        return this.settled(op.result, op.reason)
      case 'user_load':
        return this.replaceWith({ model: op.model, options: op.options })
      case 'load_again':
        return this.loadAgain()
      case 'dismiss':
        return this.dismiss()
      case 'replaced':
        return this.replacedWhileLoading()
    }
  }

  /** The engine state the status shows: reload pending while a holder remains or a refused attempt waits, starting
   *  while an attempt loads (also before the engine reads it), else the engine's own state. */
  shownEngineState(managerState: string): string {
    if (this.phase === 'waiting') return 'reload_pending'
    // Once the engine runs the model the attempt loaded, it reads running while the attempt settles (MGEN-C-036.1).
    if (this.phase === 'loading') return managerState === 'running' ? managerState : 'starting'
    return managerState
  }

  /** The reported failure the notice shows, until the model runs, the user dismisses it or a newer one replaces it. */
  failure(): ReloadFailure<O> | null {
    return this.reported
  }

  /** The model waiting or loading, and which; null when no reload is pending. */
  pending(): (ReloadTarget<O> & { phase: Phase }) | null {
    return this.target && this.phase ? { ...this.target, phase: this.phase } : null
  }

  /** A first holder's unload. One that stops the attempt still starting refuses it, and the model it stopped waits. */
  private acquired(holders: number, unloaded: ReloadTarget<O> | null): PendingReloadEffect<O>[] {
    this.holders = holders
    if (!unloaded) return []
    if (this.phase === 'loading' && this.target) {
      const stopped = this.target
      this.wait(unloaded)
      return [{ kind: 'log', line: 'refused', model: stopped.model, reason: REFUSED_HELD }]
    }
    if (this.phase !== 'waiting') this.wait(unloaded)
    return []
  }

  private settled(result: AttemptResult, reason?: string): PendingReloadEffect<O>[] {
    const attempt = this.target
    if (this.phase !== 'loading' || !attempt) return []
    if (result === 'loaded') return this.loaded(attempt)
    if (result === 'failed') return this.failed(attempt, reason ?? '')
    this.phase = 'waiting'
    const refused: PendingReloadEffect<O> = { kind: 'log', line: 'refused', model: attempt.model, reason: reason ?? REFUSED_HELD }
    return this.startIfFree([refused])
  }

  private loaded(attempt: ReloadTarget<O>): PendingReloadEffect<O>[] {
    const effects: PendingReloadEffect<O>[] = [{ kind: 'log', line: 'loaded', model: attempt.model }]
    if (this.reported) effects.push({ kind: 'clear_notice' })
    this.reported = null
    // Loaded while a holder remains: that holder's render unloads it again, and it waits for that release.
    if (this.holders > 0) this.phase = 'waiting'
    else this.clear()
    return effects
  }

  private failed(attempt: ReloadTarget<O>, reason: string): PendingReloadEffect<O>[] {
    this.reported = { ...attempt, reason }
    this.clear()
    return [
      { kind: 'log', line: 'failed', model: attempt.model, reason },
      { kind: 'report_failure', ...attempt, reason },
    ]
  }

  /** While a holder remains the user's load waits in the reload's place; with none it runs on its own path. */
  private replaceWith(load: ReloadTarget<O>): PendingReloadEffect<O>[] {
    if (this.phase === 'loading') {
      this.target = load
      return []
    }
    if (this.holders > 0) this.wait(load)
    else this.clear()
    return []
  }

  private loadAgain(): PendingReloadEffect<O>[] {
    const failure = this.reported
    if (!failure) return []
    this.target = { model: failure.model, options: failure.options }
    if (this.holders > 0) {
      this.phase = 'waiting'
      return []
    }
    this.phase = 'loading'
    return [{ kind: 'start', ...this.target }]
  }

  private dismiss(): PendingReloadEffect<O>[] {
    if (!this.reported) return []
    this.reported = null
    return [{ kind: 'clear_notice' }]
  }

  private replacedWhileLoading(): PendingReloadEffect<O>[] {
    const attempt = this.target
    if (this.phase !== 'loading' || !attempt) return []
    this.clear()
    return [{ kind: 'log', line: 'refused', model: attempt.model, reason: 'another model was loaded first' }]
  }

  /** `effects`, then the announce and start of the waiting model once no holder remains. */
  private startIfFree(effects: PendingReloadEffect<O>[]): PendingReloadEffect<O>[] {
    const waiting = this.target
    if (this.phase !== 'waiting' || !waiting || this.holders > 0) return effects
    this.phase = 'loading'
    return [...effects, { kind: 'log', line: 'announce', model: waiting.model }, { kind: 'start', ...waiting }]
  }

  private wait(target: ReloadTarget<O>): void {
    this.target = target
    this.phase = 'waiting'
  }

  private clear(): void {
    this.target = null
    this.phase = null
  }
}
