// Tells the user's own moves in the window from a page's. The browser announces each navigation before its request is
// sent, and separately names every one a document asked for: its address bar, reload and bookmarks are not among
// those. A frame of another process, a popup and the opener it moves report on sessions of their own, so every session
// is listened to from the moment it is attached. A move that was not announced is nobody's.
//
// Nothing here asks the page's session anything while a navigation waits: that session does not answer then.
import type { CDPSession, Protocol } from 'puppeteer-core'
import { ignore } from './ignore'
import { pageNaming } from './page-scripts'
import { sourceOf } from './page-world'

const USER_BINDING = '__turbollmUser'
const USER_WORLD = 'turbollm-user'
const SEARCH = 'search '

/** Tells TurboLLM of real input, which no script of the page can make, and of a search form being sent, however it
 *  is sent. Runs in a world the page cannot reach. */
const WATCH_USER = `(() => {
  const say = (what) => { try { ${USER_BINDING}(what) } catch {} }
  const naming = (${sourceOf(pageNaming)})()
  addEventListener('formdata', (e) => {
    const marks = naming.searchMarks(e.target)
    if (!marks.searchRole && !marks.singleSearchBox) return
    say('${SEARCH}' + new URL(e.target.getAttribute('action') || location.href, document.baseURI).href)
  }, true)
  for (const type of ['click', 'auxclick', 'contextmenu']) {
    addEventListener(type, (e) => {
      const link = e.isTrusted && e.composedPath().find((n) => n.tagName === 'A' || n.tagName === 'AREA')
      if (link && link.href) say('link ' + String(link.href))
    }, true)
  }
  for (const type of ['pointerdown', 'keydown']) addEventListener(type, (e) => { if (e.isTrusted) say('input') }, true)
})()`

interface Announced {
  byPage: boolean
  /** A step through the tab's history, which a script and the Back button make alike. */
  history: boolean
}

export interface Mover {
  byUser: boolean
  byPage: boolean
  history: boolean
  /** A fetch-only form that is not known to be a search is being sent. */
  sentForm: boolean
}

const address = (url: string): string => url.split('#')[0]
/** An address without what a fetch-only form writes into it. */
const formAddress = (url: string): string => address(url).split('?')[0]

export class NavigationWatch {
  /** By frame: the addresses a document has asked to move it to since it last arrived somewhere. */
  private readonly asked = new Map<string, Set<string>>()
  private readonly announced = new Map<string, Announced>()
  private readonly clickedLinks = new Set<string>()
  /** Where search forms are being sent, and addresses a form that is none of them is being sent to. */
  private readonly searches = new Set<string>()
  private readonly sentForms = new Set<string>()
  /** Addresses the user went to themselves, and those the current run was let onto. */
  private readonly ownPlaces = new Set<string>()
  private readonly allowedPlaces = new Set<string>()
  /** The user has clicked or typed in a page since the agent last acted. */
  userActed = false

  /** `acting` says whether an action of the agent's runs: what happens then is not the user's. */
  constructor(private readonly acting: () => boolean) {}

  /** Listens on every session the browser attaches from now on. Commands are queued before a new target runs. */
  start(browserSession: CDPSession): void {
    browserSession.connection()?.on('sessionattached', (session: CDPSession) => this.listen(session))
  }

  private listen(session: CDPSession): void {
    session.on('Page.frameRequestedNavigation', (e) => this.requested(e))
    session.on('Page.frameStartedNavigating', (e) => this.startedNavigating(e))
    session.on('Page.navigatedWithinDocument', ({ frameId, url }) => { this.asked.get(frameId)?.delete(url) })
    session.on('Page.frameNavigated', ({ frame }) => this.arrived(frame.id, !frame.parentId))
    session.on('Runtime.bindingCalled', ({ name, payload }) => {
      if (name !== USER_BINDING) return
      if (payload.startsWith(SEARCH)) this.searches.add(formAddress(payload.slice(SEARCH.length)))
      else this.userDid(payload)
    })
    // A session that is no page's has none of these domains. `Runtime` is left to whoever owns the session: enabled
    // here, the library would never hear of the scripts' contexts and would wait for them for ever.
    const quietly = (sent: Promise<unknown>) => { sent.catch(ignore) }
    quietly(session.send('Page.enable'))
    quietly(session.send('Runtime.addBinding', { name: USER_BINDING, executionContextName: USER_WORLD }))
    quietly(session.send('Page.addScriptToEvaluateOnNewDocument', {
      source: WATCH_USER, worldName: USER_WORLD, runImmediately: true,
    }))
  }

  private requested({ frameId, url, disposition, reason }: Protocol.Page.FrameRequestedNavigationEvent): void {
    // Heard before the request is held, in a new tab too.
    if (reason === 'formSubmissionGet' && !this.searches.delete(formAddress(url))) this.sentForms.add(address(url))
    if (disposition !== 'currentTab') return
    const urls = this.asked.get(frameId) ?? new Set<string>()
    this.asked.set(frameId, urls.add(url))
  }

  private startedNavigating({ frameId, navigationType }: Protocol.Page.FrameStartedNavigatingEvent): void {
    // A move within the document sends no request.
    if (navigationType === 'sameDocument' || navigationType === 'historySameDocument') return
    const byPage = (this.asked.get(frameId)?.size ?? 0) > 0
    this.announced.set(frameId, { byPage, history: navigationType.startsWith('history') })
  }

  private arrived(frameId: string, top: boolean): void {
    this.asked.delete(frameId)
    this.announced.delete(frameId)
    if (top) this.clickedLinks.clear()
  }

  private userDid(payload: string): void {
    if (this.acting()) return
    this.userActed = true
    if (payload.startsWith('link ')) this.clickedLinks.add(address(payload.slice(5)))
  }

  /** Who is loading `url` into the frame. `opening` is a tab a page has opened and that has no page yet. */
  moverOf(frameId: string, url: string, opening: boolean): Mover {
    const move = this.announced.get(frameId)
    const history = move?.history ?? false
    const byPage = !history && (opening || (move?.byPage ?? false))
    const byUser = !this.acting() && this.isUsers(address(url), move, opening)
    // Where the user went themselves, they can go back to.
    if (byUser && !history) this.ownPlaces.add(address(url))
    return { byUser, byPage, history, sentForm: this.sentForms.delete(address(url)) }
  }

  private isUsers(url: string, move: Announced | undefined, opening: boolean): boolean {
    if (this.clickedLinks.has(url)) return true
    if (!move) return false
    if (move.history) return this.ownPlaces.has(url) || this.allowedPlaces.has(url)
    return !move.byPage && !opening
  }

  allowed(url: string): void {
    this.allowedPlaces.add(address(url))
  }

  newRun(): void {
    this.allowedPlaces.clear()
  }

  /** The agent has acted: what the user did before says nothing about what comes now. */
  forgetUser(): void {
    this.userActed = false
    this.clickedLinks.clear()
  }
}
