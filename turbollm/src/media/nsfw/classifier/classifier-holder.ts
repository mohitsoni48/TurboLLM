// Holds the loaded classifier for the judge worker (MGNB-C-105, plan section 2): the install is checked once, when
// judging is first wanted; the model is loaded on the first item and let go after `value:mgnb.classifier.idle_unload_s`
// with nothing to judge. An instance that stalled past the judge timeout or failed is dropped, so the next item gets a
// fresh one. A load that fails makes the classifier unavailable until the daemon starts again.
import type { MediaClock } from '../../clock'
import { checkInstall, type InstallCheck } from './classifier-install'
import type { ClassifierRuntime, LoadedClassifier } from './classifier-runtime'

export type Acquired = { kind: 'ready'; classifier: LoadedClassifier; version: string; inputSize: number } | { kind: 'unavailable'; version: string | null }

export interface ClassifierHolderDeps {
  install: string
  runtime: ClassifierRuntime
  clock: MediaClock
  idleUnloadMs: number
  warn(line: string): void
}

export class ClassifierHolder {
  private check: Promise<InstallCheck> | null = null
  private checked: InstallCheck | null = null
  private loaded: { classifier: LoadedClassifier; version: string; inputSize: number } | null = null
  private loadFailed = false
  private idleTimer: unknown = null

  constructor(private readonly deps: ClassifierHolderDeps) {}

  /** Whether the classifier can be used, checking the install on the first call. */
  async isAvailable(): Promise<boolean> {
    return (await this.installCheck()).ok && !this.loadFailed
  }

  /** What the last check found without waiting: true while not checked yet. */
  knownAvailable(): boolean {
    return (this.checked?.ok ?? true) && !this.loadFailed
  }

  /** The loaded classifier, loading it first when needed; unavailable when the install or the load failed. */
  async acquire(): Promise<Acquired> {
    this.cancelIdle()
    if (this.loaded) return { kind: 'ready', ...this.loaded }
    const check = await this.installCheck()
    if (!check.ok || this.loadFailed) return { kind: 'unavailable', version: check.ok ? check.manifest.version : null }
    try {
      const classifier = await this.deps.runtime.load(check.modelPath, check.manifest)
      this.loaded = { classifier, version: check.manifest.version, inputSize: check.manifest.input_size }
      return { kind: 'ready', ...this.loaded }
    } catch (error) {
      this.loadFailed = true
      this.deps.warn(`[media] nsfw classifier could not be loaded: ${error instanceof Error ? error.message : String(error)}`)
      return { kind: 'unavailable', version: check.manifest.version }
    }
  }

  /** Nothing is left to judge: the classifier is let go once it has been idle long enough. */
  idle(): void {
    if (!this.loaded || this.idleTimer !== null) return
    this.idleTimer = this.deps.clock.setTimeout(() => {
      this.idleTimer = null
      this.drop()
    }, this.deps.idleUnloadMs)
  }

  /** Lets the loaded instance go now (idle, stalled or failed). */
  drop(): void {
    const loaded = this.loaded
    this.loaded = null
    if (!loaded) return
    loaded.classifier.unload().catch((error: unknown) => this.deps.warn(`[media] nsfw classifier unload failed: ${error instanceof Error ? error.message : String(error)}`))
  }

  stop(): void {
    this.cancelIdle()
    this.drop()
  }

  private installCheck(): Promise<InstallCheck> {
    this.check ??= checkInstall(this.deps.install)
      .catch((error: unknown): InstallCheck => ({ ok: false, reason: error instanceof Error ? error.message : String(error) }))
      .then((check) => {
        this.checked = check
        if (!check.ok) this.deps.warn(`[media] nsfw classifier unavailable: ${check.reason}`)
        return check
      })
    return this.check
  }

  private cancelIdle(): void {
    if (this.idleTimer === null) return
    this.deps.clock.clearTimeout(this.idleTimer)
    this.idleTimer = null
  }
}
