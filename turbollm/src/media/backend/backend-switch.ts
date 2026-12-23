// The backend the queue talks to: whichever one Settings > Media generation selects at the moment (MGEN-C-001). A job
// stays with the backend it was handed to, so interrupts and removes go to that one even after the setting changes.
import type { Mode } from '../domain/values'
import { type BackendAvailability, type BackendEvent, type BackendInputs, type BackendJob, BackendUnreachable, type MediaBackend } from './contract'

export class BackendSwitch implements MediaBackend {
  readonly kind = 'switch'
  private readonly listeners = new Set<(event: BackendEvent) => void>()
  private readonly unsubscribes: (() => void)[] = []
  private readonly handedTo = new Map<string, MediaBackend>()

  constructor(
    private readonly backends: ReadonlyMap<string, MediaBackend>,
    private readonly selectedName: () => string,
  ) {
    for (const backend of new Set(backends.values())) {
      this.unsubscribes.push(backend.subscribe((event) => this.forward(backend, event)))
    }
  }

  /** The selected backend, or null when the setting names one this platform does not have. */
  selected(): MediaBackend | null {
    return this.backends.get(this.selectedName()) ?? null
  }

  async availability(): Promise<BackendAvailability> {
    return (await this.selected()?.availability()) ?? { state: 'not_configured' }
  }

  modes(): readonly Mode[] {
    return this.selected()?.modes() ?? []
  }

  sharesGpu(): boolean {
    return this.selected()?.sharesGpu() ?? false
  }

  subscribe(listener: (event: BackendEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async accept(job: BackendJob, inputs: BackendInputs, workflow: unknown): Promise<void> {
    const backend = this.selected()
    if (!backend) throw new BackendUnreachable('no media generation backend is selected')
    this.handedTo.set(job.id, backend)
    await backend.accept(job, inputs, workflow)
  }

  async interrupt(jobId: string): Promise<void> {
    await this.handedTo.get(jobId)?.interrupt(jobId)
  }

  async remove(jobId: string): Promise<void> {
    await this.handedTo.get(jobId)?.remove(jobId)
    this.handedTo.delete(jobId)
  }

  /** The selected backend's node definition listing, or null when it has none (MGWF-C-103, SF-26). */
  async nodeListing(signal: AbortSignal): Promise<Record<string, unknown> | null> {
    const backend = this.selected()
    return backend?.nodeListing ? backend.nodeListing(signal) : null
  }

  /** Brings the selected backend up when it can be started (MGEN-C-003). */
  async start(signal: AbortSignal): Promise<boolean> {
    const backend = this.selected()
    return backend?.start ? backend.start(signal) : false
  }

  close(): void {
    for (const unsubscribe of this.unsubscribes.splice(0)) unsubscribe()
    for (const backend of new Set(this.backends.values())) backend.close?.()
  }

  private forward(from: MediaBackend, event: BackendEvent): void {
    if (this.handedTo.get(event.jobId) !== from) return
    for (const listener of this.listeners) listener(event)
  }

  /** The job ended: its backend is no longer needed for it. */
  forget(jobId: string): void {
    this.handedTo.delete(jobId)
  }
}
