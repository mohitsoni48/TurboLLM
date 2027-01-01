// The reverse-gate unit of the ComfyUI GPU guard (gpu-guard-split GPGS-D-003, F-011). Before TurboLLM loads a model
// it asks ComfyUI to drop its VRAM (`POST {url}/free`), the mirror of the gate node's acquire and release. The two
// are one mutual-exclusion policy: the free-call fires only while no render claims the GPU, so an in-flight render is
// never interrupted, and a load meeting a claim is refused with the paused text instead.
import type { ConfigStore } from '../config/config'
import type { FetchImpl } from './comfy-guard-ports'
import { LoadPausedError } from './manager'

/** The refusal of a load while a render claims the GPU. Manager.load stores it as the engine's error (not a failed
 *  load), and the release recognises it there to resume that load. */
export const LOAD_PAUSED = 'ComfyUI is rendering — model loading is paused until its queue finishes.'

/** Short by design: a slow or hung ComfyUI must not stall a load, which goes ahead when the call fails. */
const FREE_TIMEOUT_MS = 10_000

export interface ReverseGateCollaborators {
  store: ConfigStore
  http: FetchImpl
  /** A holder claims the GPU (from the moment its acquire begins). */
  isClaimed(): boolean
}

export class ReverseGate {
  // Concurrent loads (rapid LLM and image alternation) share one /free request.
  private freeing: Promise<void> | null = null

  constructor(private readonly collaborators: ReverseGateCollaborators) {}

  /** The pre-start check the load paths run inside the load gate: the /free request, bracketed by the refusal, since a
   *  load that waited for the gate or for /free (up to 10 s) can meet an acquire that arrived meanwhile. */
  async freeComfyUIBeforeLoad(): Promise<void> {
    this.refuseLoadWhileHeld()
    await this.requestComfyUIFree()
    this.refuseLoadWhileHeld()
  }

  /** The refusal itself, also the pre-spawn check: after the pre-start check a vLLM or SGLang start still awaits its
   *  preflight and a port, and a render acquiring there finds no engine to stop. */
  refuseLoadWhileHeld(): void {
    if (this.collaborators.isClaimed()) throw new LoadPausedError(LOAD_PAUSED)
  }

  private async requestComfyUIFree(): Promise<void> {
    const cfg = this.collaborators.store.snapshot().comfyui
    if (!cfg.enabled || !cfg.reverseGate || !cfg.url || this.collaborators.isClaimed()) return
    if (this.freeing !== null) return this.freeing
    this.freeing = this.postFree(`${cfg.url.replace(/\/+$/, '')}/free`)
    try {
      await this.freeing
    } finally {
      this.freeing = null
    }
  }

  /** Every failure is non-fatal: the load goes ahead, as the gate node treats an unreachable TurboLLM. */
  private async postFree(url: string): Promise<void> {
    try {
      const res = await this.collaborators.http(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ unload_models: true, free_memory: true }),
        signal: AbortSignal.timeout(FREE_TIMEOUT_MS),
      })
      if (res.ok) console.log('[comfy-guard] freed ComfyUI VRAM before model load.')
      else console.warn(`[comfy-guard] ComfyUI /free returned ${res.status} — loading anyway.`)
    } catch (e) {
      // A TypeError (fetch failed, connection refused) is ComfyUI simply not running: silent.
      if (!(e instanceof TypeError)) {
        console.warn(`[comfy-guard] unexpected error calling ComfyUI /free (${e instanceof Error ? e.message : e}) — loading anyway.`)
      }
    }
  }
}
