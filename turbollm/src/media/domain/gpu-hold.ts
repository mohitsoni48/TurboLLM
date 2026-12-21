// The counted GPU hold shared by the generation queue and the ComfyUI gate node (MGEN-C-030, MGEN-C-031, MGEN-C-034,
// MGEN-C-035, MGEN-C-104), as pure decisions: the first holder unloads, later holders do not; the last release
// reloads the swapped-out model or the start requested meanwhile; a release during an unload is applied once the
// unload ends; every model start path waits while any holder remains and reports its failure.

export type GpuHolder = 'queue' | 'gate_node'

export interface LoadedModel<O = string> {
  model: string
  options: O
}

export type GpuHoldOp<O = string> =
  | { op: 'acquire'; holder: GpuHolder; unloading: boolean }
  | { op: 'unload_done' }
  | { op: 'release'; holder: GpuHolder }
  | { op: 'model_start'; path: string; model: string; options: O; fails: boolean }
  | { op: 'user_load'; model: string; options: O }

export type GpuEffect<O = string> =
  | { kind: 'unload'; model: string }
  | { kind: 'reload' | 'load'; model: string; options: O }
  | { kind: 'failed_load'; model: string }

interface PendingStart<O> {
  model: string
  options: O
  fails: boolean
}

export class GpuHoldDecisions<O = string> {
  private loaded: LoadedModel<O> | null
  private swapped: LoadedModel<O> | null = null
  private pending: PendingStart<O> | null = null
  private isUnloading = false
  private readonly held = new Set<GpuHolder>()

  constructor(private readonly options: { loaded: LoadedModel<O> | null; sharesGpu: boolean }) {
    this.loaded = options.loaded
  }

  holders(): GpuHolder[] {
    return [...this.held]
  }

  apply(op: GpuHoldOp<O>): GpuEffect<O>[] {
    switch (op.op) {
      case 'acquire':
        return this.acquire(op.holder, op.unloading)
      case 'unload_done':
        this.isUnloading = false
        return this.held.size === 0 ? this.lastRelease() : []
      case 'release':
        return this.release(op.holder)
      case 'model_start':
        return this.start({ model: op.model, options: op.options, fails: op.fails })
      case 'user_load':
        return this.start({ model: op.model, options: op.options, fails: false })
    }
  }

  private acquire(holder: GpuHolder, unloading: boolean): GpuEffect<O>[] {
    if (holder === 'queue' && !this.queueNeedsHold()) return []
    const isFirst = this.held.size === 0
    this.held.add(holder)
    if (!isFirst || !this.loaded) return []
    const unloaded = this.loaded
    this.swapped = unloaded
    this.loaded = null
    this.isUnloading = unloading
    return [{ kind: 'unload', model: unloaded.model }]
  }

  private queueNeedsHold(): boolean {
    return this.options.sharesGpu && (this.loaded !== null || this.held.size > 0)
  }

  private release(holder: GpuHolder): GpuEffect<O>[] {
    if (!this.held.delete(holder)) return []
    return this.held.size === 0 && !this.isUnloading ? this.lastRelease() : []
  }

  private start(start: PendingStart<O>): GpuEffect<O>[] {
    if (this.held.size > 0 || this.isUnloading) {
      this.pending = start
      return []
    }
    return [this.run(start)]
  }

  private lastRelease(): GpuEffect<O>[] {
    const pending = this.pending
    const swapped = this.swapped
    this.pending = null
    this.swapped = null
    if (pending) return [this.run(pending)]
    if (!swapped) return []
    this.loaded = swapped
    return [{ kind: 'reload', model: swapped.model, options: swapped.options }]
  }

  private run(start: PendingStart<O>): GpuEffect<O> {
    if (start.fails) {
      this.loaded = null
      return { kind: 'failed_load', model: start.model }
    }
    this.loaded = { model: start.model, options: start.options }
    return { kind: 'load', model: start.model, options: start.options }
  }
}
