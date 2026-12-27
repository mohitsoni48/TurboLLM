// The real ControlledBrowser: what the agent sees and does in its tab of a browser this daemon started.
import { ignore } from './ignore'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Browser, KeyInput } from 'puppeteer-core'
import { Tabs, type Tab } from './browser-tabs'
import type { GatewayAccess } from './browser-gateway'
import { chooseOption, elementFor, focusAndSelect, hasFocus, isOnTop, type Scan, scanPage } from './page-scripts'
import { activationOf, keyToPress } from './keys'
import {
  callOf, focusedElement, namingCallOf, nodeAt, nodeOfObject, PageWorld, type Point, readTree, sideOfFrame,
} from './page-world'
import type { ActionTarget, ActResult, ControlledBrowser, NavigationGate, PageAction, PageObservation } from './ports'
import { type Area, blackOut, pictureWidth } from './redaction'
import { RequestGuard } from './request-guard'
import {
  clickTarget, type DomTree, fieldTarget, judgementOf, keyTarget, NOTHING, sensitiveFields, UNREADABLE,
} from './risk'

const LOAD_TIMEOUT_MS = 30_000
const SETTLE_MS = 300
const SCREENSHOT_RETRY_MS = 500
const SCREENSHOT_ATTEMPTS = 10
const WAIT_ACTION_MS = 1_000
const COVER_ATTEMPTS = 3
/** Around a covered field, for its edge. */
const COVER_MARGIN_PX = 2
const SCROLL_PX = 600
const DENIED_PERMISSIONS = ['camera', 'microphone', 'geolocation', 'notifications'] as const

interface Found {
  world: PageWorld
  objectId: string
}

const failed = (note: string): ActResult => ({ ok: false, note })
const COVERED = 'the element is covered by something else'
const GONE = 'the element is no longer on the page'
const CHANGED = 'what it would act on changed'

export class PuppeteerBrowser implements ControlledBrowser {
  private readonly tabs: Tabs
  private guardian: RequestGuard | null = null
  private readonly worlds = new WeakMap<Tab, PageWorld>()
  /** The frame context each ref of the last observation lives in. */
  private refs = new Map<string, number>()
  private nextRef = 1
  /** How the last inspected action was judged: it is made only if that still holds. */
  private judged: string | null = null
  /** Fields once seen to hold secrets: a page that renames one afterwards does not uncover it. */
  private readonly secrets = new Set<number>()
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
  }

  /** Sets the browser's refusals and the guard before anything is loaded. */
  async start(): Promise<void> {
    this.browser.on('disconnected', () => this.disconnected())
    const session = await this.browser.target().createCDPSession()
    session.on('Browser.downloadWillBegin', () => { this.blocked = true })
    await session.send('Browser.setDownloadBehavior', { behavior: 'deny', eventsEnabled: true })
    for (const name of DENIED_PERMISSIONS) {
      await session.send('Browser.setPermission', { permission: { name }, setting: 'denied' })
    }
    this.guardian = new RequestGuard(session, this.tabs, {
      access: this.access, resolver: this.resolver, refused: () => { this.blocked = true },
    })
    await this.tabs.start()
    await this.guardian.start()
  }

  guard(gate: NavigationGate | null): void {
    if (this.guardian) this.guardian.gate = gate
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

  async inspect(action: PageAction): Promise<ActionTarget | null> {
    const target = await this.reaching(action)
    this.judged = target && judgementOf(target)
    return target
  }

  /** What the action would act on as the browser reports it now; null when its element is gone. */
  private async reaching(action: PageAction): Promise<ActionTarget | null> {
    const { session, page } = this.tabs.agent
    const ref = 'ref' in action ? action.ref : undefined
    if (!ref) {
      const focused = await focusedElement(page, { session, world: this.worldOf(this.tabs.agent) })
      if (focused === 'nothing') return NOTHING
      return focused ? keyTarget(focused.tree, focused.node) : { ...UNREADABLE, sensitive: false }
    }
    const found = await this.find(ref)
    if (!found) return null
    const point = action.type === 'click' ? await this.middleOf(found) : null
    const tree = await readTree(session)
    const element = tree.node(await nodeOfObject(session, found.objectId))
    if (!element) return null
    if (action.type === 'click') {
      return clickTarget(tree, element, point && tree.node(await nodeAt(session, point)))
    }
    if (action.type === 'key') return keyTarget(tree, element)
    const target = fieldTarget(tree, element)
    if (target.sensitive) this.secrets.add(element.id)
    return target
  }

  private async stillAsJudged(action: PageAction): Promise<boolean> {
    const now = await this.reaching(action)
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
      this.tabs.forgetUser()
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
      case 'click': return this.click(action)
      case 'type': return this.type(tab, action)
      case 'select': return this.select(action)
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

  private async find(ref: string): Promise<Found | null> {
    const context = this.refs.get(ref)
    if (context === undefined) return null
    const world = this.worldOf(this.tabs.agent)
    const objectId = await world.object(context, callOf(elementFor, ref))
    return objectId ? { world, objectId } : null
  }

  /** Where a click on the element would be made, with the element scrolled into view. */
  private async middleOf({ objectId }: Found): Promise<Point | null> {
    const { session } = this.tabs.agent
    await session.send('DOM.scrollIntoViewIfNeeded', { objectId }).catch(ignore)
    const reply = await session.send('DOM.getContentQuads', { objectId }).catch(() => null)
    const quad = reply?.quads[0]
    return quad ? { x: (quad[0] + quad[4]) / 2, y: (quad[1] + quad[5]) / 2 } : null
  }

  /** A real click at the element's middle, refused when something else would receive it. */
  private async click(action: Extract<PageAction, { type: 'click' }>): Promise<ActResult> {
    const found = await this.find(action.ref)
    if (!found) return failed(GONE)
    const point = await this.middleOf(found)
    if (!point) return failed(GONE)
    if (!await found.world.onObject<boolean>(found.objectId, isOnTop)) return failed(COVERED)
    const { mouse } = this.tabs.agent.page
    // The pointer arrives first: a page can put something else under it as it does.
    await mouse.move(point.x, point.y)
    if (!await this.stillAsJudged(action)) return failed(CHANGED)
    await mouse.down()
    await mouse.up()
    return { ok: true }
  }

  private async type(tab: Tab, action: Extract<PageAction, { type: 'type' }>): Promise<ActResult> {
    const found = await this.find(action.ref)
    if (!found || !await found.world.onObject<boolean>(found.objectId, focusAndSelect)) return failed(GONE)
    // A page can change the field as it gets the focus, into one that asks.
    if (!await this.stillAsJudged(action)) return failed(CHANGED)
    if (action.text) await tab.session.send('Input.insertText', { text: action.text })
    else await tab.page.keyboard.press('Delete')
    return { ok: true }
  }

  private async select(action: Extract<PageAction, { type: 'select' }>): Promise<ActResult> {
    const found = await this.find(action.ref)
    if (!found) return failed(GONE)
    if (!await this.stillAsJudged(action)) return failed(CHANGED)
    const chosen = await found.world.onObject<boolean>(found.objectId, chooseOption, action.value)
    return chosen ? { ok: true } : failed('no such entry in the list')
  }

  private async press(tab: Tab, action: Extract<PageAction, { type: 'key' }>): Promise<ActResult> {
    const { key, ref } = action
    if (ref) {
      const found = await this.find(ref)
      if (!found) return failed(GONE)
      await tab.session.send('DOM.focus', { objectId: found.objectId })
      // A page can pass the focus on, and the key would then activate something else than what was judged.
      if (!await this.keptFocus(tab, found)) return failed('the element did not keep the focus')
    }
    if (activationOf(key) && !await this.stillAsJudged(action)) return failed(CHANGED)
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
    this.lastPicture = await this.coveredPicture(tab)
    return this.lastPicture
  }

  /** The picture with every sensitive field black. Where they are is read before and after it is taken: a page whose
   *  fields will not hold still, or cannot be read, gives a black picture. */
  private async coveredPicture(tab: Tab): Promise<Uint8Array> {
    let picture: Uint8Array = new Uint8Array()
    for (let attempt = 0; attempt < COVER_ATTEMPTS; attempt++) {
      const before = await this.secretAreas(tab).catch(() => null)
      picture = await this.picture(tab)
      const after = await this.secretAreas(tab).catch(() => null)
      if (!before || !after || JSON.stringify(before) !== JSON.stringify(after)) continue
      if (before.length === 0) return picture
      const scale = pictureWidth(picture) / await this.viewportWidth(tab)
      return blackOut(picture, before.map((area) => ({
        left: (area.left - COVER_MARGIN_PX) * scale, top: (area.top - COVER_MARGIN_PX) * scale,
        right: (area.right + COVER_MARGIN_PX) * scale, bottom: (area.bottom + COVER_MARGIN_PX) * scale,
      })))
    }
    return blackOut(picture, 'all')
  }

  private async viewportWidth(tab: Tab): Promise<number> {
    const world = this.worldOf(tab)
    const [main] = await world.contextsOfFrames()
    return world.evaluate<number>(main, 'innerWidth')
  }

  /** Where the sensitive fields are, in the tab's own coordinates. A cross-origin frame holding one is covered whole. */
  private async secretAreas(tab: Tab): Promise<Area[]> {
    const tree = await readTree(tab.session)
    for (const field of sensitiveFields(tree)) this.secrets.add(field.id)
    const covered = [...this.secrets].filter((id) => tree.node(id))
    for (const frame of await this.secretFrames(tab, tree, tab.session)) covered.push(frame)
    const areas: Area[] = []
    for (const backendNodeId of covered) {
      // An element that is not drawn has no box, and nothing of it is in the picture.
      const reply = await tab.session.send('DOM.getBoxModel', { backendNodeId }).catch(() => null)
      if (!reply) continue
      const q = reply.model.border
      const [xs, ys] = [[q[0], q[2], q[4], q[6]], [q[1], q[3], q[5], q[7]]]
      areas.push({ left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) })
    }
    return areas
  }

  /** The cross-origin frame elements with a sensitive field somewhere inside, or inside that cannot be read. */
  private async secretFrames(tab: Tab, tree: DomTree, session: Tab['session']): Promise<number[]> {
    const found: number[] = []
    for (const element of tree.elements()) {
      if (!element.frameId || element.content || !['iframe', 'frame', 'object'].includes(element.tag)) continue
      if (await this.holdsSecrets(tab, element.frameId, session)) found.push(element.id)
    }
    return found
  }

  private async holdsSecrets(tab: Tab, frameId: string, parent: Tab['session']): Promise<boolean> {
    const side = sideOfFrame(tab.page, frameId, parent)
    if (!side) return true
    const tree = await readTree(side.session).catch(() => null)
    if (!tree) return true
    return sensitiveFields(tree).length > 0 || (await this.secretFrames(tab, tree, side.session)).length > 0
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
