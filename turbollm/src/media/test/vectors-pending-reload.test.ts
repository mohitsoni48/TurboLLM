// mgen_pending_reload over the planned engines/pending-reload.ts (plan section 11.3 A): the one pending-reload record of
// MGEN-C-116 that production's ModelReload uses, so these vectors test the code that ships. The harness plays the
// Manager and the holder count the real guard feeds the record (GpuHolders), and reads what the record decides.
//
// The seam this test binds (the implementer builds it to this shape):
//   class PendingReload<O> {
//     apply(op: PendingReloadOp<O>): PendingReloadEffect<O>[]
//     shownEngineState(managerState: string): string   // 'reload_pending' | the Manager's state ('starting' while an
//                                                      // attempt is under way, even before the Manager reads it)
//     failure(): { model: string; options: O; reason: string } | null   // the reported failure the notice shows
//   }
//   PendingReloadOp:  { op: 'acquire'; holders: number; unloaded: { model, options } | null }  (holders after it)
//                     { op: 'release'; holders: number }                                      (holders after it)
//                     { op: 'outcome'; result: 'loaded' | 'refused' | 'failed'; reason?: string }
//                     { op: 'user_load'; model; options } | { op: 'load_again' } | { op: 'dismiss' }
//   PendingReloadEffect: { kind: 'start'; model; options }            start an attempt now
//                        { kind: 'log'; line: 'announce' | 'loaded' | 'refused' | 'failed'; model; reason? }
//                        { kind: 'report_failure'; model; options; reason }
//                        { kind: 'clear_notice' }
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { caseCriteria, seamClass, vectorTestName } from './test-support/vector-cases'
import { loadVectors } from './test-support/vectors'

type Holder = 'queue' | 'gate_node'

interface LoadedModel {
  model: string
  options: string
}

type VectorOp =
  | { op: 'acquire'; holder: Holder }
  | { op: 'release'; holder: Holder }
  | { op: 'outcome'; result: 'loaded' | 'refused' | 'failed'; reason?: string }
  | { op: 'user_load'; model: string; options: string }
  | { op: 'load_again' }
  | { op: 'dismiss' }

type PendingReloadOp =
  | { op: 'acquire'; holders: number; unloaded: LoadedModel | null }
  | { op: 'release'; holders: number }
  | Exclude<VectorOp, { op: 'acquire' } | { op: 'release' }>

type PendingReloadEffect =
  | ({ kind: 'start' } & LoadedModel)
  | { kind: 'log'; line: 'announce' | 'loaded' | 'refused' | 'failed'; model: string; reason?: string }
  | ({ kind: 'report_failure'; reason: string } & LoadedModel)
  | { kind: 'clear_notice' }

interface PendingReload {
  apply(op: PendingReloadOp): PendingReloadEffect[]
  shownEngineState(managerState: string): string
  failure(): (LoadedModel & { reason: string }) | null
}

type PendingReloadClass = new () => PendingReload

interface Scenario {
  running: LoadedModel
  ops: VectorOp[]
}

interface Expected {
  shown: string[]
  log: string[]
  notice: { text: string; model: string; options: string; reason: string } | null
  running: LoadedModel | null
}

const vectors = loadVectors<Scenario, Expected>('mgen_pending_reload')

/** The vector's wording of one log line effect. */
function logWords(effect: Extract<PendingReloadEffect, { kind: 'log' }>): string {
  switch (effect.line) {
    case 'announce':
      return `reloading ${effect.model}`
    case 'loaded':
      return `reloaded ${effect.model}`
    case 'refused':
      return `reload of ${effect.model} refused: GPU held`
    case 'failed':
      return `reload of ${effect.model} failed: ${effect.reason}`
  }
}

/** The vector names the pending state by its string key and every other state by the Manager's own name. */
function shownLabel(state: string): string {
  return state === 'reload_pending' ? 'mgen.engine.reload_pending' : state
}

/** The Manager as the guard drives it: what runs, the attempt under way, and the state it reports. */
class PlayedManager {
  state: 'running' | 'starting' | 'stopped' | 'error' = 'running'
  running: LoadedModel | null
  private attempt: LoadedModel | null = null

  constructor(running: LoadedModel) {
    this.running = running
  }

  /** The first holder's unload stops a running model; an attempt not settled yet keeps the state starting. */
  unloadForFirstHolder(): LoadedModel | null {
    if (this.state !== 'running') return null
    const unloaded = this.running
    this.running = null
    this.state = 'stopped'
    return unloaded
  }

  start(model: LoadedModel): void {
    this.attempt = model
    this.state = 'starting'
  }

  /** An attempt's outcome. One that loads while a holder remains is unloaded again for that render. */
  settle(result: 'loaded' | 'refused' | 'failed', holders: number): void {
    if (result === 'loaded' && holders === 0) {
      this.running = this.attempt
      this.state = 'running'
    } else {
      this.state = result === 'failed' ? 'error' : 'stopped'
    }
    this.attempt = null
  }
}

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry), async () => {
    const PendingReload = await seamClass<PendingReloadClass>('engines/pending-reload.ts', 'PendingReload', caseCriteria(vectors, entry))
    const record = new PendingReload()
    const manager = new PlayedManager(entry.input.running)
    const holders = new Set<Holder>()
    const shown: string[] = []
    const log: string[] = []

    const toRecord = (op: VectorOp): PendingReloadOp => {
      if (op.op === 'acquire') {
        const isFirst = holders.size === 0
        holders.add(op.holder)
        return { op: 'acquire', holders: holders.size, unloaded: isFirst ? manager.unloadForFirstHolder() : null }
      }
      if (op.op === 'release') {
        holders.delete(op.holder)
        return { op: 'release', holders: holders.size }
      }
      if (op.op === 'outcome') manager.settle(op.result, holders.size)
      return op
    }

    for (const op of entry.input.ops) {
      for (const effect of record.apply(toRecord(op))) {
        if (effect.kind === 'start') manager.start({ model: effect.model, options: effect.options })
        if (effect.kind === 'log') log.push(logWords(effect))
      }
      shown.push(shownLabel(record.shownEngineState(manager.state)))
    }

    const failure = record.failure()
    const notice = failure ? { text: 'mgen.error.reload_failed', model: failure.model, options: failure.options, reason: failure.reason } : null
    const reported = { shown, log, notice, running: manager.state === 'running' ? manager.running : null }
    assert.deepEqual(reported, entry.expect, `${entry.id} ops ${JSON.stringify(entry.input.ops)}`)
  })
}
