// The browser's tabs and which one is the agent's. Only the agent's own actions move it: a tab its action opened
// becomes its tab, and when that closes it goes back to the opener, or else to the newest tab left. What the user
// opens or selects changes nothing.
import type { Browser, CDPSession, Dialog, Frame, Page, Target } from 'puppeteer-core'

export interface Tab {
  page: Page
  session: CDPSession
  /** The id of the tab's target, which is also the frame id of its main frame. */
  id: string
  opener: Tab | null
  dialog: Dialog | null
}

export interface TabEvents {
  /** A download or a file picker was refused. */
  blocked: () => void
  dialogOpened: () => void
  /** No tab is left. */
  emptied: () => void
}

/** The id the protocol's events carry for a frame. The library has no public name for it. */
export const frameIdOf = (frame: Frame): string => (frame as unknown as { _id: string })._id

export class Tabs {
  /** Oldest first. */
  private readonly all: Tab[] = []
  private current: Tab | null = null
  /** True while an action of the agent's runs: only then does a new tab become the agent's. */
  acting = false

  constructor(private readonly browser: Browser, private readonly events: TabEvents) {}

  async start(): Promise<void> {
    this.browser.on('targetcreated', (target) => { void this.adopt(target) })
    const pages = await this.browser.pages()
    for (const page of pages) await this.add(page, null)
    if (this.all.length === 0) await this.add(await this.browser.newPage(), null)
    this.current = this.all[0]
  }

  get agent(): Tab {
    if (!this.current) throw new Error('The browser has no tab left.')
    return this.current
  }

  private async adopt(target: Target): Promise<void> {
    if (target.type() !== 'page') return
    try {
      const page = await target.page()
      if (!page || this.all.some((tab) => tab.page === page)) return
      const openerPage = await target.opener()?.page()
      const opener = this.all.find((tab) => tab.page === openerPage) ?? null
      const tab = await this.add(page, opener)
      if (this.acting && opener && opener === this.current) this.current = tab
    } catch {
      // The tab closed before it could be looked at: there is nothing to follow.
    }
  }

  private async add(page: Page, opener: Tab | null): Promise<Tab> {
    const known = this.all.find((tab) => tab.page === page)
    if (known) return known
    const session = await page.createCDPSession()
    const { targetInfo } = await session.send('Target.getTargetInfo')
    const tab: Tab = { page, session, id: targetInfo.targetId, opener, dialog: null }
    this.all.push(tab)
    page.on('close', () => this.remove(tab))
    page.on('dialog', (dialog) => {
      tab.dialog = dialog
      this.events.dialogOpened()
    })
    // Every tab refuses file pickers: the agent can never choose a local file.
    session.on('Page.fileChooserOpened', () => this.events.blocked())
    await session.send('Page.enable')
    // This session is ours alone: with it on, the user's clicks and typing in the tab are heard.
    await session.send('Runtime.enable')
    await session.send('Page.setInterceptFileChooserDialog', { enabled: true })
    await session.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    return tab
  }

  private remove(tab: Tab): void {
    const at = this.all.indexOf(tab)
    if (at < 0) return
    this.all.splice(at, 1)
    if (this.current === tab) {
      let back = tab.opener
      while (back && !this.all.includes(back)) back = back.opener
      this.current = back ?? this.all.at(-1) ?? null
    }
    if (this.all.length === 0) this.events.emptied()
  }

  byId(id: string): Tab | undefined {
    return this.all.find((tab) => tab.id === id)
  }

  /** The tab and the frame a frame id belongs to, frames of other sites included. */
  frame(id: string): { tab: Tab; frame: Frame } | null {
    for (const tab of this.all) {
      const frame = tab.page.frames().find((candidate) => frameIdOf(candidate) === id)
      if (frame) return { tab, frame }
    }
    return null
  }
}
