// A real test daemon (test-support/test-daemon.ts) booted with the media generation boot seam of the plan
// (section 5, "Boot and test seams"): `BootOptions.media = { backends, clock, platform, workflows }`. The config block
// `mediaGeneration` and the ComfyUI start fields are the plan's persisted formats (section 3, config.ts).
import type { Config } from '../../../config/config'
import { bootTestDaemon, type TestDaemon } from '../../../test-support/test-daemon'
import { ContractClient } from './contract-client'
import { EventLog } from './event-log'

/** The injected clock of the media module (plan section 2: every timer goes through it). */
export interface MediaClock {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

/** A clock that moves only when the test advances it. */
export class ManualClock implements MediaClock {
  private current: number
  private readonly timers = new Map<number, { at: number; fn: () => void }>()
  private nextId = 1

  constructor(start = Date.UTC(2026, 0, 1)) {
    this.current = start
  }

  now(): number {
    return this.current
  }

  setTimeout(fn: () => void, ms: number): number {
    const id = this.nextId++
    this.timers.set(id, { at: this.current + ms, fn })
    return id
  }

  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number)
  }

  /** Moves time on by `ms`, running every timer that falls due, in order. */
  advance(ms: number): void {
    const until = this.current + ms
    for (;;) {
      const due = [...this.timers.entries()].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0]
      if (!due) break
      this.timers.delete(due[0])
      this.current = due[1].at
      due[1].fn()
    }
    this.current = until
  }

  pending(): number {
    return this.timers.size
  }
}

/** A workflow definition as the queue records it (media/queue/workflows.ts WorkflowDefinition): its name and version,
 *  the mode it serves, the requested fields it reads and the defaults it resolves the rest to. */
export interface TestWorkflow {
  name: string
  version: string
  mode: string
  fields: readonly string[]
  defaults: Record<string, number>
}

export interface MediaGenerationConfig {
  backend: string
  sharesGpu: boolean | null
  linkId: string | null
}

export interface MediaBootOptions {
  /** Backends the platform offers, by config name; `test` is the harness's test-backend. */
  backends?: Record<string, unknown>
  /** The selected backend (`mediaGeneration.backend`); defaults to `test` when a test backend is given. */
  backend?: string
  clock?: MediaClock
  platform?: 'desktop' | 'android'
  /** Workflows the harness adds for a flow's precondition (flow:mgen-job-lifecycle: "a workflow that ignores the
   *  negative prompt field"), each used for its mode in place of the built-in default. Assumed seam: the media boot
   *  options' `workflows`, beside `backends` and `clock`; the plan names no other way to give the daemon one. */
  workflows?: readonly TestWorkflow[]
  /** ComfyUI settings (address, gate toggle, start command and working folder). */
  comfyui?: Partial<{ url: string; enabled: boolean; startCommand: string; workingFolder: string; gatePath: string }>
  sharesGpu?: boolean | null
  linkId?: string | null
  configure?: (c: Config) => void
  /** The gallery's boot seam (media-generation/gallery plan, section 5: `BootOptions.media.gallery`): the clock of the
   *  transfer addresses and, in unit-level checks only, a thumbnail maker in place of the real one. */
  gallery?: { clock?: MediaClock; thumbnailMaker?: unknown }
  /** The NSFW blur boot seam (media-generation/nsfw-blur plan, section 5.3: `BootOptions.media.nsfw`): the classifier
   *  install directory and the classifier runtime (the fake classifier in tests). */
  nsfw?: { install?: string; runtime?: unknown }
  /** Any other boot option of the test daemon. */
  boot?: Record<string, unknown>
}

export interface MediaDaemon extends TestDaemon {
  client: ContractClient
  subscribe(headers?: Record<string, string>): EventLog
}

/** Boots a test daemon whose media module uses the given backends, clock and platform. */
export async function bootMediaDaemon(opts: MediaBootOptions = {}): Promise<MediaDaemon> {
  const backend = opts.backend ?? (opts.backends?.test ? 'test' : 'comfyui')
  const media = { backends: opts.backends, clock: opts.clock, platform: opts.platform ?? 'desktop', workflows: opts.workflows, gallery: opts.gallery, nsfw: opts.nsfw }
  const daemon = await bootTestDaemon(
    (c) => {
      const config = c as unknown as Record<string, Record<string, unknown>>
      config.mediaGeneration = { backend, sharesGpu: opts.sharesGpu ?? null, linkId: opts.linkId ?? null }
      config.comfyui = { ...config.comfyui, ...opts.comfyui }
      opts.configure?.(c)
    },
    { media, ...opts.boot } as Parameters<typeof bootTestDaemon>[1],
  )
  const logs: EventLog[] = []
  return {
    ...daemon,
    client: new ContractClient(daemon.origin),
    subscribe(headers = {}) {
      const log = EventLog.subscribe(daemon.origin, headers)
      logs.push(log)
      return log
    },
    async stop() {
      for (const log of logs) log.close()
      await daemon.stop()
    },
  }
}

/** A valid text to image submission from a chat message (MGEN-C-010). */
export function textToImage(prompt = 'a red fox', extra: Record<string, unknown> = {}) {
  return {
    mode: 'text_to_image' as const,
    prompt,
    origin: { kind: 'api' as const, request: `req-${prompt}` },
    ...extra,
  }
}
