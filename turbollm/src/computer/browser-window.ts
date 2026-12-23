// The one controlled browser window and its profile. The window outlives a run; the profile remembers which browser
// made it until the user clears it.
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserId } from '../contract/computer'
import { writeFileAtomicSync } from '../util/atomic-write'
import type { BrowserLauncher, ControlledBrowser, InstalledBrowser } from './ports'

export class BrowserWindow {
  private current: Promise<ControlledBrowser> | null = null
  private launches = 0
  private readonly closedByUser = new Set<() => void>()
  private readonly folder: string

  constructor(private readonly launcher: BrowserLauncher, dataDir: string) {
    this.folder = join(dataDir, 'computer')
  }

  private get profileDir(): string {
    return join(this.folder, 'profile')
  }

  private get record(): string {
    return join(this.folder, 'profile.json')
  }

  profileBrowser(): BrowserId | null {
    try {
      return (JSON.parse(readFileSync(this.record, 'utf8')) as { browser: BrowserId }).browser
    } catch (e) {
      // An unreadable record must not let another browser open the profile.
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw e
    }
  }

  /** Told when the user closes the window. Returns the unsubscribe. */
  onClosedByUser(listener: () => void): () => void {
    this.closedByUser.add(listener)
    return () => { this.closedByUser.delete(listener) }
  }

  /** The open window, or a new one. A browser that cannot start is not tried again in another way. */
  open(browser: InstalledBrowser): Promise<ControlledBrowser> {
    this.current ??= this.launch(browser)
    return this.current
  }

  private async launch(browser: InstalledBrowser): Promise<ControlledBrowser> {
    try {
      mkdirSync(this.folder, { recursive: true })
      // Recorded before the first launch: a profile must never exist without its owner.
      writeFileAtomicSync(this.record, JSON.stringify({ browser: browser.id }))
      const launch = ++this.launches
      const window = await this.launcher.launch({ browser, profileDir: this.profileDir })
      window.onClosed(() => {
        // A window that was replaced or closed by TurboLLM says nothing about the one open now.
        if (launch !== this.launches || !this.current) return
        this.current = null
        for (const listener of [...this.closedByUser]) listener()
      })
      return window
    } catch (e) {
      this.current = null
      throw e
    }
  }

  async close(): Promise<void> {
    const closing = this.current
    this.current = null
    if (!closing) return
    // A launch that failed left no window to close.
    const window = await closing.catch(() => null)
    await window?.close()
  }

  async clearData(): Promise<void> {
    await this.close()
    rmSync(this.profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    rmSync(this.record, { force: true })
  }
}
