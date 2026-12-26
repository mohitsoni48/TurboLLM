// The real ControlledBrowser: what the agent sees and does in its tab of a browser this daemon started.
import { ignore } from './ignore'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Browser, KeyInput } from 'puppeteer-core'
import { findRef, type Found, type InspectedTab, middleOf, reaching, reachesAt } from './action-inspector'
import { judgementOf } from './action-target'
import { Tabs, type Tab } from './browser-tabs'
import type { GatewayAccess } from './browser-gateway'
import { focusedElement, nodeOfObject } from './dom-reading'
import { NavigationWatch } from './navigation-watch'
import { chooseEntry, entryOfValue, focusAndSelect, hasFocus, type Scan, scanPage } from './page-scripts'
import { keyToPress } from './keys'
import { namingCallOf, PageWorld, sourceOf } from './page-world'
import { PictureCover } from './picture-cover'
import type { ActionTarget, ActResult, ControlledBrowser, NavigationGate, PageAction, PageObservation } from './ports'
import { RequestGuard } from './request-guard'

const LOAD_TIMEOUT_MS = 30_000
const SETTLE_MS = 300
const SCREENSHOT_RETRY_MS = 500
const SCREENSHOT_ATTEMPTS = 10
const WAIT_ACTION_MS = 1_000
const SCROLL_PX = 600
const DENIED_PERMISSIONS = ['camera', 'microphone', 'geolocation', 'notifications'] as const

const failed = (note: string): ActResult => ({ ok: false, note })
const COVERED = 'the element is covered by something else'
const GONE = 'the element is no longer on the page'
const CHANGED = 'what it would act on changed'

type ActionOf<T extends PageAction['type']> = Extract<PageAction, { type: T }>

export class PuppeteerBrowser implements ControlledBrowser {
  private readonly tabs: Tabs
  private readonly watch: NavigationWatch
  private guardian: RequestGuard | null = null
  private readonly worlds = new WeakMap<Tab, PageWorld>()
  /** The frame context each ref of the last observation lives in. */
  private refs = new Map<string, number>()
  private nextRef = 1
  /** How the last inspected action was judged: it is made only if that still holds. */
  private judged: string | null = null
  private readonly cover = new PictureCover()
  private blocked = false
  private dialogOpened: () => void = ignore
  private lastSeen: { url: string; title: string } = { url: 'about:blank', title: '' }
  private lastPicture: Uint8Array = new Uint8Array()
  private readonly closeListeners: (() => void)[] = []
  private closing = false

  constructor(
    private readonly browser: Browser,
    private readonly access: GatewayAccess | null,
    private readonly stop: () => Promise<void>,
    private readonly resolver: (host: string) => Promise<string[]>,
  ) {
    this.tabs = new Tabs(browser, {
      blocked: () => { this.blocked = true },
      dialogOpened: () => this.dialogOpened(),
      emptied: () => { void this.browser.close().catch(ignore) },
    })
    this.watch = new NavigationWatch(() => this.tabs.acting)
  }

  /** Sets the browser's refusals and the guard before anything is loaded. */
  async start(): Promise<void> {
    this.browser.on('disconnected', () => this.disconnected())
    const session = await this.browser.target().createCDPSession()
    this.watch.start(session)
    session.on('Browser.downloadWillBegin', () => { this.blocked = true })
    await session.send('Browser.setDownloadBehavior', { behavior: 'deny', eventsEnabled: true })
    for (const name of DENIED_PERMISSIONS) {
      await session.send('Browser.setPermission', { permission: { name }, setting: 'denied' })
    }
    this.guardian = new RequestGuard(session, this.tabs, {
      access: this.access,
      resolver: this.resolver,
      watch: this.watch,
      workers: () => this.browser.targets().filter((t) => t.type() === 'service_worker').map((t) => t.url()),
      refused: () => { this.blocked = true },
    })
    await this.tabs.start()
    await this.guardian.start()
  }

  guard(gate: NavigationGate | null): void {
    this.guardian?.ask(gate)
  }

  onClosed(listener: () => void): void {
    this.closeListeners.push(listener)
  }

  async close(): Promise<void> {
    this.closing = true
    await this.stop()
  }

  private disconnected(): void {
    this.access?.close()
    if (this.closing) return
    void this.stop()
    for (const listener of this.closeListeners) listener()
  }

  private worldOf(tab: Tab): PageWorld {
    let world = this.worlds.get(tab)
    if (!world) this.worlds.set(tab, (world = new PageWorld(tab.session)))
    return world
  }

  async observe(): Promise<PageObservation> {
    const tab = this.tabs.agent
    const { dialog } = tab
    // An open dialog stops the page's scripts, so only the dialog can be shown.
    if (dialog) {
      const kind = dialog.type() === 'confirm' || dialog.type() === 'prompt' ? dialog.type() as 'confirm' | 'prompt' : 'alert'
      return { ...this.lastSeen, text: '', elements: [], dialog: { kind, message: dialog.message() } }
    }
    try {
      return await this.scan(tab)
    } catch {
      // The document was replaced while it was being read.
      this.worldOf(tab).forget()
      await this.loaded(tab)
      return this.scan(tab)
    }
  }

  private async scan(tab: Tab): Promise<PageObservation> {
    const world = this.worldOf(tab)
    const elements: PageObservation['elements'] = []
    const texts: string[] = []
    const refs = new Map<string, number>()
    for (const context of await world.contextsOfFrames()) {
      const scan = await world.evaluate<Scan>(context, namingCallOf(scanPage, this.nextRef))
      this.nextRef = scan.next
      for (const element of scan.elements) refs.set(element.ref, context)
      elements.push(...scan.elements)
      texts.push(scan.text)
    }
    this.refs = refs
    this.lastSeen = { url: tab.page.url(), title: await tab.page.title() }
    return { ...this.lastSeen, text: texts.filter(Boolean).join('\n'), elements }
  }

  private inspected(tab: Tab): InspectedTab {
    return { page: tab.page, session: tab.session, world: this.worldOf(tab), refs: this.refs }
  }

  async inspect(action: PageAction): Promise<ActionTarget | null> {
    const tab = this.tabs.agent
    const target = await reaching(this.inspected(tab), action)
    this.judged = target && judgementOf(target)
    // Seen to hold a secret now, it stays covered whatever the page calls it later.
    if (target?.sensitive && 'ref' in action && action.ref) await this.coverLater(tab, action.ref)
    return target
  }

  private async coverLater(tab: Tab, ref: string): Promise<void> {
    const found = await findRef(this.inspected(tab), ref)
    if (found) this.cover.remember(tab.session, await nodeOfObject(tab.session, found.objectId))
  }

  private async stillAsJudged(tab: Tab, action: PageAction): Promise<boolean> {
    const now = await reaching(this.inspected(tab), action)
    return !!now && judgementOf(now) === this.judged
  }

  async act(action: PageAction): Promise<ActResult> {
    const tab = this.tabs.agent
    this.blocked = false
    this.tabs.acting = true
    try {
      const opened = new Promise<ActResult>((resolve) => { this.dialogOpened = () => resolve({ ok: true }) })
      const work = this.perform(tab, action)
      // An input that opened a dialog is answered only once the dialog is closed.
      work.catch(ignore)
      const result = await Promise.race([work, opened])
      await this.settle()
      return this.blocked ? failed('blocked') : result
    } catch (e) {
      // The load's own timer can run out while it waits for the user; the action is over only when they answer.
      if ((e as Error).name === 'TimeoutError' && (this.guardian?.holding ?? 0) > 0) {
        await this.settle()
        if (!this.blocked) return { ok: true }
      }
      return failed(this.blocked ? 'blocked' : /net::\w+/.exec((e as Error).message)?.[0] ?? 'the action did not work')
    } finally {
      this.watch.forgetUser()
      this.tabs.acting = false
      this.dialogOpened = ignore
    }
  }

  private async perform(tab: Tab, action: PageAction): Promise<ActResult> {
    const { page } = tab
    switch (action.type) {
      case 'open':
        // A dialog left open would hold the page: dismissing it is the harmless answer.
        await this.closeDialog(tab, false)
        await page.goto(action.url, { waitUntil: 'load', timeout: LOAD_TIMEOUT_MS })
        return { ok: true }
      case 'back':
        await page.goBack({ waitUntil: 'load', timeout: LOAD_TIMEOUT_MS })
        return { ok: true }
      case 'click': return this.click(tab, action)
      case 'type': return this.type(tab, action)
      case 'select': return this.select(tab, action)
      case 'key': return this.press(tab, action)
      case 'scroll': return this.scroll(tab, action.direction)
      case 'wait':
        await sleep(WAIT_ACTION_MS)
        return { ok: true }
      case 'dialog': return await this.closeDialog(tab, action.accept) ? { ok: true } : failed('no dialog is open')
    }
  }

  private async closeDialog(tab: Tab, accept: boolean): Promise<boolean> {
    const { dialog } = tab
    if (!dialog) return false
    tab.dialog = null
    await (accept ? dialog.accept() : dialog.dismiss())
    return true
  }

  private find(tab: Tab, ref: string): Promise<Found | null> {
    return findRef(this.inspected(tab), ref)
  }

  /** A real click at the element's middle, refused when something else would receive it. */
  private async click(tab: Tab, action: ActionOf<'click'>): Promise<ActResult> {
    const found = await this.find(tab, action.ref)
    if (!found) return failed(GONE)
    const point = await middleOf(tab.session, found)
    if (!point) return failed(GONE)
    if (!await reachesAt(tab.session, found, point)) return failed(COVERED)
    const { mouse } = tab.page
    // The pointer arrives first: a page can put something else under it as it does.
    await mouse.move(point.x, point.y)
    if (this.judged !== null && !await this.stillAsJudged(tab, action)) return failed(CHANGED)
    await mouse.down()
    await mouse.up()
    return { ok: true }
  }

  private async type(tab: Tab, action: ActionOf<'type'>): Promise<ActResult> {
    const found = await this.find(tab, action.ref)
    if (!found || !await found.world.onObject<boolean>(found.objectId, focusAndSelect)) return failed(GONE)
    // A page can change the field as it gets the focus, into one that asks.
    if (this.judged !== null && !await this.stillAsJudged(tab, action)) return failed(CHANGED)
    if (action.text) await tab.session.send('Input.insertText', { text: action.text })
    else await tab.page.keyboard.press('Delete')
    return { ok: true }
  }

  private async select(tab: Tab, action: ActionOf<'select'>): Promise<ActResult> {
    const found = await this.find(tab, action.ref)
    if (!found) return failed(GONE)
    if (this.judged !== null && !await this.stillAsJudged(tab, action)) return failed(CHANGED)
    const entry = await found.world.elementFrom(found.objectId, sourceOf(entryOfValue), action.value)
    const chosen = !!entry && await found.world.onObject<boolean>(entry, chooseEntry)
    return chosen ? { ok: true } : failed('no such entry in the list')
  }

  private async press(tab: Tab, action: ActionOf<'key'>): Promise<ActResult> {
    const { key, ref } = action
    if (ref) {
      const found = await this.find(tab, ref)
      if (!found) return failed(GONE)
      await tab.session.send('DOM.focus', { objectId: found.objectId })
      // A page can pass the focus on, and the key would then activate something else than what was judged.
      if (!await this.keptFocus(tab, found)) return failed('the element did not keep the focus')
    }
    if (this.judged !== null && !await this.stillAsJudged(tab, action)) return failed(CHANGED)
    await tab.page.keyboard.press(keyToPress(key) as KeyInput)
    return { ok: true }
  }

  /** The focus can also pass from an element into a shadow tree of its own, which the element does not show. */
  private async keptFocus(tab: Tab, found: Found): Promise<boolean> {
    if (!await found.world.onObject<boolean>(found.objectId, hasFocus)) return false
    const focused = await focusedElement(tab.page, { session: tab.session, world: found.world })
    return !!focused && focused !== 'nothing' && focused.node.id === await nodeOfObject(tab.session, found.objectId)
  }

  private async scroll(tab: Tab, direction: string): Promise<ActResult> {
    const x = direction === 'left' ? -SCROLL_PX : direction === 'right' ? SCROLL_PX : 0
    const y = direction === 'up' ? -SCROLL_PX : direction === 'down' ? SCROLL_PX : 0
    await tab.page.evaluate(`scrollBy(${x}, ${y})`)
    return { ok: true }
  }

  /** Waits for what the action started: a held page load, a new tab, a document still loading. */
  private async settle(): Promise<void> {
    await sleep(SETTLE_MS)
    while ((this.guardian?.holding ?? 0) > 0) await sleep(50)
    const tab = this.tabs.agent
    if (!tab.dialog) await this.loaded(tab)
  }

  private async loaded(tab: Tab): Promise<void> {
    // A page that never finishes loading is read as it is.
    await tab.page.waitForFunction('document.readyState === "complete"', { timeout: LOAD_TIMEOUT_MS / 3 }).catch(ignore)
  }

  async screenshot(): Promise<Uint8Array> {
    const tab = this.tabs.agent
    // A dialog holds the page, so no new picture can be taken.
    if (tab.dialog) return this.lastPicture
    this.lastPicture = await this.cover.picture(tab, this.worldOf(tab), () => this.picture(tab))
    return this.lastPicture
  }

  /** Asked of the browser directly: puppeteer's own screenshot waits for the tab to be in front, and the user may
   *  be looking at another one. The first request for a tab that has gone behind another can go unanswered while the
   *  next one is answered at once, so it is asked again. */
  private async picture(tab: Tab): Promise<Uint8Array<ArrayBuffer>> {
    const asked: Promise<{ data: string }>[] = []
    for (let attempt = 0; attempt < SCREENSHOT_ATTEMPTS; attempt++) {
      const request = tab.session.send('Page.captureScreenshot', { format: 'png' })
      request.catch(ignore)
      asked.push(request)
      const shot = await Promise.race([...asked, sleep(SCREENSHOT_RETRY_MS, null, { ref: false })])
      if (shot) return new Uint8Array(Buffer.from(shot.data, 'base64'))
    }
    throw new Error('The page could not be pictured.')
  }
}
