// The prompt-cache unit of the ComfyUI GPU guard (gpu-guard-split GPGS-D-004, F-014). With the opt-in on, the
// unload would evict the model's prompt cache, so the first holder's unload saves the slot-0 KV to disk first (a
// capped request that never delays ComfyUI past the cap), and the reload restores it once the model runs again,
// turning the slow re-prefill of a long prefix into a cheap copy. See ./slot-cache.
import type { ConfigStore } from '../config/config'
import type { WarnLine } from '../observability/warn-line'
import type { FetchImpl, GuardClock, TimerHandle } from './comfy-guard-ports'
import type { Manager, StartOpts } from './manager'
import { cacheEligible, restoreSlot, SAVE_CAP_MS, saveSlot, slotCacheDir, slotCacheKey, TTL_MS } from './slot-cache'

/** Just over the manager's 120 s readiness window. A model running when it fires is still restored (error surfacing
 *  ERRS-C-001.8). */
const RESTORE_DEADLINE_MS = 130_000

/** Why a saved prompt cache is not restored: written as one warn line, never naming the model (ERRS-C-001.11). */
type SkipReason = 'the engine failed' | 'the model was not ready in time' | 'a different model is running' | 'the engine address is unknown'

/** How the wait for the reloaded engine ended. */
type WaitEnd = 'running' | 'error' | 'deadline' | 'new render'

export interface PromptCacheCollaborators {
  store: ConfigStore
  manager: Manager
  http: FetchImpl
  clock: GuardClock
  /** Counts acquires: a new one means a new render began. */
  acquireCount(): number
  /** The model the next release reloads, as the reload unit has it now. */
  suspendedModel(): StartOpts | null
  /** Where a skipped restore is reported. */
  warn: WarnLine
}

/** A saved file whose restore a new render interrupted, with the reload it belonged to. */
interface CarriedFile {
  file: string
  opts: StartOpts
}

interface RestoreWait extends CarriedFile {
  endWithoutRestore(): void
}

export class PromptCacheKeeper {
  // The file this unload cycle saved; only a cache saved this cycle is restored.
  private savedFile: string | null = null
  private carried: CarriedFile | null = null
  private wait: RestoreWait | null = null
  private isSaving = false

  constructor(private readonly collaborators: PromptCacheCollaborators) {}

  /** The first holder's unload begins: a restore still waiting for readiness ends (a new render stops that engine),
   *  and its file may be carried to the next release (keepCarriedFile). */
  beginUnload(): void {
    if (this.wait) {
      this.carried = { file: this.wait.file, opts: this.wait.opts }
      this.wait.endWithoutRestore()
    }
    this.savedFile = null
  }

  /** The capped save of `running`'s cache before the force stop; the stop follows whether it succeeds or not. */
  async saveBeforeStop(running: StartOpts): Promise<void> {
    const base = this.collaborators.manager.target()
    if (!cacheEligible(running, this.collaborators.store.snapshot().comfyui) || !base) return
    const filename = slotCacheKey(running)
    this.isSaving = true
    try {
      const isSaved = await saveSlot({
        http: this.collaborators.http,
        base,
        dir: this.cacheDir(),
        filename,
        capMs: SAVE_CAP_MS,
        ttlMs: TTL_MS,
        now: this.collaborators.clock.now(),
      })
      this.savedFile = isSaved ? filename : null
    } finally {
      this.isSaving = false
    }
  }

  /** Once the unload has saved (or not): a file whose restore a new render interrupted stays the one to restore when
   *  that render saved none and its release reloads the same model. Dropped, that cache was gone for good, and an
   *  auto-queued prompt usually catches the reload starting. */
  keepCarriedFile(): void {
    const carried = this.carried
    this.carried = null
    if (carried && this.savedFile === null && this.collaborators.suspendedModel() === carried.opts) this.savedFile = carried.file
  }

  /** The release's reload takes the saved file (null when none was saved this cycle). */
  takeSavedFile(): string | null {
    const file = this.savedFile
    this.savedFile = null
    return file
  }

  /** A reload refused by a new render keeps its file for that render's release. */
  keepSavedFile(file: string | null): void {
    this.savedFile = file
  }

  /** The saved file belongs to a model the release no longer reloads. */
  dropSavedFile(): void {
    this.savedFile = null
  }

  /** After the reload of `start`: restores `file` once the engine reports running. An error state, a new render
   *  (`render` is no longer the latest acquire) or the deadline ends the wait with no restore; every ending but a new
   *  render's writes one warn line saying why (ERRS-C-001). Never rejects. */
  async restoreWhenRunning(start: StartOpts, file: string, render: number): Promise<void> {
    if (this.collaborators.acquireCount() !== render) {
      this.carried = { file, opts: start }
      if (!this.isSaving) this.keepCarriedFile()
      return
    }
    const state = this.collaborators.manager.status().state
    const end: WaitEnd = state === 'running' || state === 'error' ? state : await this.waitForReadiness(start, file)
    if (end === 'running') return this.restoreInto(start, file)
    if (end === 'error') return this.skipRestore('the engine failed')
    if (end === 'deadline') return this.skipRestore('the model was not ready in time')
  }

  private waitForReadiness(start: StartOpts, file: string): Promise<WaitEnd> {
    return new Promise<WaitEnd>((resolve) => {
      const end = (how: WaitEnd) => {
        stopListening()
        this.collaborators.clock.clearTimeout(deadline)
        this.wait = null
        resolve(how)
      }
      const atDeadline = () => end(this.collaborators.manager.status().state === 'running' ? 'running' : 'deadline')
      const deadline: TimerHandle = this.collaborators.clock.setTimeout(atDeadline, RESTORE_DEADLINE_MS)
      deadline.unref?.()
      const stopListening = this.collaborators.manager.onStateChange((state) => {
        if (state === 'running' || state === 'error') end(state)
      })
      this.wait = { file, opts: start, endWithoutRestore: () => end('new render') }
    })
  }

  /** Only into the model it was saved from (the file is named by slotCacheKey: model path, launch args, engine
   *  version): the reload's start can end with another model running (ejected while it loaded, or a swap). A failed
   *  restore request is reported by restoreSlot, naming the model the cache was saved from (ERRS-C-001.7). */
  private async restoreInto(start: StartOpts, file: string): Promise<void> {
    const running = this.collaborators.manager.currentOpts()
    if (!running || slotCacheKey(running) !== file) return this.skipRestore('a different model is running')
    const base = this.collaborators.manager.target()
    if (!base) return this.skipRestore('the engine address is unknown')
    await restoreSlot({ http: this.collaborators.http, base, dir: this.cacheDir(), filename: file, model: start.model.name })
  }

  private skipRestore(reason: SkipReason): void {
    this.collaborators.warn(`[comfy-guard] prompt-cache restore skipped: ${reason}`)
  }

  private cacheDir(): string {
    return slotCacheDir(this.collaborators.store.dir())
  }
}
