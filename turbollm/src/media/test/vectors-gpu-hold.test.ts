// mgen_gpu_hold over the planned domain/gpu-hold.ts: counted holders, one unload for the first, one reload (or the
// start requested meanwhile) for the last, releases during an unload applied once it ends, every start held.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { caseCriteria, seamClass, vectorTestName } from './test-support/vector-cases'
import { loadVectors } from './test-support/vectors'

type Holder = 'queue' | 'gate_node'

interface LoadedModel {
  model: string
  options: string
}

type GpuHoldOp =
  | { op: 'acquire'; holder: Holder; unloading?: boolean }
  | { op: 'unload_done' }
  | { op: 'release'; holder: Holder }
  | { op: 'model_start'; path: string; model: string; options: string; fails?: boolean }
  | { op: 'user_load'; model: string; options: string }
  | { op: 'read_hold' }

type DecisionOp = Exclude<GpuHoldOp, { op: 'read_hold' }>

interface GpuEffect {
  kind: 'unload' | 'reload' | 'load' | 'failed_load'
  model: string
  options?: string
}

interface GpuHoldDecisions {
  apply(op: DecisionOp): GpuEffect[]
  holders(): Holder[]
}

type GpuHoldDecisionsClass = new (options: { loaded: LoadedModel | null; sharesGpu: boolean }) => GpuHoldDecisions

interface GpuHoldScenario {
  loaded: LoadedModel | null
  shares_gpu: boolean
  ops: GpuHoldOp[]
}

const vectors = loadVectors<GpuHoldScenario, { effects: string[]; loaded: LoadedModel | null }>('mgen_gpu_hold')

function describeEffect(effect: GpuEffect): string {
  return effect.kind === 'unload' || effect.kind === 'failed_load'
    ? `${effect.kind} ${effect.model}`
    : `${effect.kind} ${effect.model} ${effect.options}`
}

/** What is on the GPU after an effect: the effects are the only way the decisions change the loaded model. */
function loadedAfter(effect: GpuEffect): LoadedModel | null {
  if (effect.kind === 'unload' || effect.kind === 'failed_load') return null
  return { model: effect.model, options: effect.options ?? '' }
}

function decisionOpOf(op: DecisionOp): DecisionOp {
  if (op.op === 'acquire') return { op: 'acquire', holder: op.holder, unloading: op.unloading ?? false }
  if (op.op === 'model_start') return { ...op, fails: op.fails ?? false }
  return op
}

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry), async () => {
    const GpuHoldDecisions = await seamClass<GpuHoldDecisionsClass>('media/domain/gpu-hold.ts', 'GpuHoldDecisions', caseCriteria(vectors, entry))
    const decisions = new GpuHoldDecisions({ loaded: entry.input.loaded, sharesGpu: entry.input.shares_gpu })
    const effects: string[] = []
    let loaded = entry.input.loaded

    for (const op of entry.input.ops) {
      if (op.op === 'read_hold') {
        effects.push(`hold ${[...decisions.holders()].sort().join('+') || 'none'}`)
        continue
      }
      for (const effect of decisions.apply(decisionOpOf(op))) {
        effects.push(describeEffect(effect))
        loaded = loadedAfter(effect)
      }
    }

    assert.deepEqual({ effects, loaded }, entry.expect)
  })
}
