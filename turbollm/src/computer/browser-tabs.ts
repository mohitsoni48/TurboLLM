// The browser's tabs and which one is the agent's. Only the agent's own actions move it: a tab its action opened
// becomes its tab, and when that closes it goes back to the opener, or else to the newest tab left. What the user
// opens or selects changes nothing.
import type { Browser, CDPSession, Dialog, Frame, Page, Target } from 'puppeteer-core'
import { ignore } from './ignore'

export interface Tab {
  page: Page
  session: CDPSession
  /** The id of the tab's target, which is also the frame id of its main frame. */
  id: string
  opener: Tab | null
  dialog: Dialog | null
  /** The page asked for the navigation that is under way. */
  pageAsked: boolean
  /** Addresses of links the user clicked, and whether they clicked or typed at all, since the agent last acted. */
  clickedLinks: Set<string>
  userActed: boolean
}

const USER_BINDING = '__turbollmUser'
const USER_WORLD = 'turbollm-user'

/** Tells TurboLLM of real input, which no script of the page can make. Runs in a world the page cannot reach. */
const WATCH_USER = `(() => {
  const say = (what) => { try { ${USER_BINDING}(what) } catch {} }
  for (const type of ['click', 'auxclick', 'contextmenu']) {
    addEventListener(type, (e) => {
      const link = e.isTrusted && e.composedPath().find((n) => n.tagName === 'A' || n.tagName === 'AREA')
      if (link && link.href) say('link ' + String(link.href))
    }, true)
  }
  for (const type of ['pointerdown', 'keydown']) addEventListener(type, (e) => { if (e.isTrusted) say('input') }, true)
})()`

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
  /** Frames of other processes already listened to. */
  private readonly watched = new WeakSet<CDPSession>()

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
    const tab: Tab = {
      page, session, id: targetInfo.targetId, opener, dialog: null, pageAsked: false, clickedLinks: new Set(), userActed: false,
    }
    this.all.push(tab)
    page.on('close', () => this.remove(tab))
    page.on('dialog', (dialog) => {
      tab.dialog = dialog
      this.events.dialogOpened()
    })
    // Every tab refuses file pickers: the agent can never choose a local file.
    session.on('Page.fileChooserOpened', () => this.events.blocked())
    await session.send('Page.enable')
    await session.send('Page.setInterceptFileChooserDialog', { enabled: true })
    await session.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await this.watchMoves(tab)
    return tab
  }

  /** What tells the user's own moves from the page's: the browser names every navigation a document asks for, which
   *  its own address bar, Back and bookmarks are not among. */
  private async watchMoves(tab: Tab): Promise<void> {
    this.watchRequested(tab, tab.session)
    tab.session.on('Page.frameNavigated', ({ frame }) => { if (frame.id === tab.id) this.arrived(tab) })
    tab.session.on('Page.navigatedWithinDocument', ({ frameId }) => { if (frameId === tab.id) tab.pageAsked = false })
    tab.session.on('Runtime.bindingCalled', ({ name, payload }) => {
      if (name !== USER_BINDING || this.acting) return
      tab.userActed = true
      if (payload.startsWith('link ')) tab.clickedLinks.add(payload.slice(5).split('#')[0])
    })
    await tab.session.send('Runtime.enable')
    await tab.session.send('Runtime.addBinding', { name: USER_BINDING, executionContextName: USER_WORLD })
    await tab.session.send('Page.addScriptToEvaluateOnNewDocument', {
      source: WATCH_USER, worldName: USER_WORLD, runImmediately: true,
    })
    // A frame of another process can move the tab too, and says so on its own session.
    tab.page.on('framenavigated', (frame) => {
      const { client } = frame as unknown as { client?: CDPSession }
      if (!client || client === tab.session || this.watched.has(client)) return
      this.watched.add(client)
      this.watchRequested(tab, client)
      client.send('Page.enable').catch(ignore)
    })
  }

  private watchRequested(tab: Tab, session: CDPSession): void {
    session.on('Page.frameRequestedNavigation', ({ frameId, disposition }) => {
      if (frameId === tab.id && disposition === 'currentTab') tab.pageAsked = true
    })
  }

  private arrived(tab: Tab): void {
    tab.pageAsked = false
    tab.userActed = false
    tab.clickedLinks.clear()
  }

  /** The agent has acted: what the user did before says nothing about what comes now. */
  forgetUser(): void {
    for (const tab of this.all) {
      tab.userActed = false
      tab.clickedLinks.clear()
    }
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
