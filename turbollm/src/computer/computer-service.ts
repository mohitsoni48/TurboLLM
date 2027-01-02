// The one object behind /api/v1/computer: whether Computer can start, the single active run, and the saved ones.
import type { ComputerOverview, Run, RunSummary, RunTarget } from '../contract/computer'
import { type Availability, evaluateAvailability } from './availability'
import { chooseBrowser, type HostOs } from './browser-choice'
import { BrowserWindow } from './browser-window'
import type { ComputerPorts, InstalledBrowser } from './ports'
import { RunRepository } from './run-repository'
import { RunSession, type RunContext, type UserAnswer } from './run-session'

export type ComputerRefusal =
  | 'busy' | 'no_model' | 'no_browser' | 'no_desktop' | 'no_screen_control' | 'no_vision' | 'browser_removed' | 'request_gone'
  | 'run_active' | 'not_found'

/** On a page such a model still has the text to go by. Of a screen it would know nothing, and click at a guess. */
export const NO_VISION_NOTE = 'This model cannot see images, so it cannot control the screen.'

export class Refused extends Error {
  constructor(readonly code: ComputerRefusal) {
    super(code)
  }
}

const HOST_OS: HostOs = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux'

export class ComputerService {
  private readonly repository: RunRepository
  private readonly window: BrowserWindow
  private readonly listeners = new Set<(runId: string) => void>()
  private session: RunSession | null = null
  /** A start that has claimed the single slot and is still looking things up. */
  private starting = false

  constructor(private readonly ports: ComputerPorts) {
    this.repository = new RunRepository(ports.store.dir())
    this.window = new BrowserWindow(ports.launcher, ports.store.dir())
  }

  get enabled(): boolean {
    return this.ports.store.snapshot().daemon.experimental.computer === true
  }

  subscribe(listener: (runId: string) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  async overview(): Promise<ComputerOverview> {
    const { availability, choice, primary } = await this.availability()
    const screenNote = this.screenNote() ?? (primary && !primary.vision ? NO_VISION_NOTE : null)
    return {
      offered: availability.offered,
      startAvailable: availability.startAvailable,
      texts: availability.texts,
      browser: choice.browser ? { id: choice.browser } : null,
      ...(choice.missing ? { missingBrowser: choice.missing } : {}),
      screenAvailable: screenNote === null,
      ...(screenNote === null ? {} : { screenNote }),
      activeRun: this.session?.view() ?? null,
    }
  }

  /** Why this machine's own screen cannot be controlled, or null when it can. */
  private screenNote(): string | null {
    if (!this.ports.desktopAvailable()) return 'A desktop session is needed to control the screen.'
    return this.ports.desktop.unsupported()
  }

  async start(task: string, target: RunTarget = 'browser'): Promise<string> {
    // Claimed before any await, so two starts sent together cannot both pass.
    if (this.session || this.starting) throw new Refused('busy')
    this.starting = true
    try {
      const session = await this.newSession(task, target)
      this.session = session
      session.start()
      return session.id
    } finally {
      this.starting = false
    }
  }

  stop(runId: string): void {
    if (this.session?.id === runId) this.session.end('stopped')
  }

  answer(runId: string, requestId: string, answer: UserAnswer): void {
    if (this.session?.id !== runId || !this.session.answer(requestId, answer)) throw new Refused('request_gone')
  }

  run(id: string): Run {
    const run = this.session?.id === id ? this.session.view() : this.repository.get(id)
    if (!run) throw new Refused('not_found')
    return run
  }

  runs(): RunSummary[] {
    return this.repository.list().map((saved) => {
      const run = this.session?.id === saved.id ? this.session.view() : saved
      const { id, task, model, state, startedAt, endedAt } = run
      return { id, task, model, state, startedAt, endedAt }
    })
  }

  picture(runId: string, name: string): Uint8Array<ArrayBuffer> {
    const png = this.repository.picture(runId, name)
    if (!png) throw new Refused('not_found')
    return png
  }

  delete(id: string): void {
    if (this.session?.id === id) throw new Refused('run_active')
    this.repository.delete(id)
    this.changed(id)
  }

  deleteAll(): void {
    for (const run of this.repository.list()) {
      if (this.session?.id !== run.id) this.repository.delete(run.id)
    }
    this.changed('')
  }

  async clearBrowserData(): Promise<void> {
    if (this.session || this.starting) throw new Refused('run_active')
    this.starting = true
    try {
      await this.window.clearData()
    } finally {
      this.starting = false
    }
    this.changed('')
  }

  /** The open browser may no longer be used: the run stops and the window closes. The next run starts a new one. */
  async stopAndClose(): Promise<void> {
    this.session?.end('stopped')
    await this.window.close()
  }

  markInterrupted(): void {
    this.repository.markInterrupted(this.ports.clock.now())
  }

  async shutdown(): Promise<void> {
    this.session?.end('interrupted')
    await this.window.close()
  }

  private async newSession(task: string, target: RunTarget): Promise<RunSession> {
    const { availability, choice, installed, primary } = await this.availability()
    if (availability.texts.includes('no-desktop')) throw new Refused('no_desktop')
    if (!primary?.chat) throw new Refused('no_model')
    const context: RunContext = {
      ports: this.ports,
      repository: this.repository,
      window: this.window,
      changed: (runId) => this.changed(runId),
      ended: (ended) => { if (this.session === ended) this.session = null },
    }
    // A screen run needs no browser: it works in whatever the user already has open.
    if (target === 'screen') {
      if (this.screenNote() !== null) throw new Refused('no_screen_control')
      if (!primary.vision) throw new Refused('no_vision')
      return new RunSession(context, task, primary, { target: 'screen' })
    }
    const browser = installed.find((b) => b.id === choice.browser)
    if (!browser || !availability.startAvailable) throw new Refused(choice.text === 'browser-removed' ? 'browser_removed' : 'no_browser')
    return new RunSession(context, task, primary, { target: 'browser', browser })
  }

  private async availability(): Promise<{
    availability: Availability
    choice: ReturnType<typeof chooseBrowser>
    installed: InstalledBrowser[]
    primary: ReturnType<ComputerPorts['model']['primary']>
  }> {
    const installed = await this.ports.locator.installed()
    const ids = installed.map((b) => b.id)
    const profileBrowser = this.window.profileBrowser()
    const primary = this.ports.model.primary()
    const availability = evaluateAvailability({
      platform: HOST_OS, desktop: this.ports.desktopAvailable(), enabled: this.enabled, installed: ids, profileBrowser, primary,
    })
    return { availability, choice: chooseBrowser({ os: HOST_OS, installed: ids, profileBrowser }), installed, primary }
  }

  private changed(runId: string): void {
    for (const listener of [...this.listeners]) listener(runId)
  }
}

export function createComputerService(ports: ComputerPorts): ComputerService {
  return new ComputerService(ports)
}
