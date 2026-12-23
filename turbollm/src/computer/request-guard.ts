// Every request the browser makes passes here once, before it is sent: the proxy's sign-in is answered, a page load
// of the agent's tab is put to the run, and a public page is kept from calling or moving to addresses on this machine
// or network. What the browser may reach at all is decided by browser-gateway.ts, not here.
import { isIP } from 'node:net'
import { ignore } from './ignore'
import type { CDPSession, Protocol } from 'puppeteer-core'
import type { GatewayAccess } from './browser-gateway'
import { bareHost, isLoopbackAddress, isPrivateHost } from './net-address'
import type { Tabs, Tab } from './browser-tabs'
import type { Mover, NavigationWatch } from './navigation-watch'
import type { NavigationGate } from './ports'

const isLocal = (host: string) => isLoopbackAddress(host) || isPrivateHost(host)

/** The host of a web address, or null: `about:blank`, `data:` and the header value `null` name none. */
const hostOf = (address: string | undefined): string | null => URL.parse(address ?? '')?.hostname || null

/** Where a document is being loaded. */
interface Placed {
  /** In the agent's tab, or in a tab it is opening. */
  agents: boolean
  embedded: boolean
  /** A tab a page has opened and that has no page yet. */
  opening: boolean
  /** The address of the page it moves away from, or of the one that opened its tab. */
  from: string
}

export interface GuardOptions {
  access: GatewayAccess | null
  resolver: (host: string) => Promise<string[]>
  watch: NavigationWatch
  /** The addresses of the service workers running now: one can move a tab of its site unannounced. */
  workers: () => string[]
  refused: () => void
}

const MOVES_KEPT = 200
const BLANK = ['', 'about:blank']

export class RequestGuard {
  private gate: NavigationGate | null = null
  /** Page loads waiting for the gate. */
  holding = 0
  private readonly challenged = new Set<string>()
  /** Who started each page load under way, so that a redirect is judged as its start was. */
  private readonly movers = new Map<string, Mover>()

  constructor(
    private readonly session: CDPSession,
    private readonly tabs: Tabs,
    private readonly options: GuardOptions,
  ) {}

  async start(): Promise<void> {
    this.session.on('Fetch.requestPaused', (event) => { void this.paused(event) })
    this.session.on('Fetch.authRequired', (event) => { void this.signIn(event) })
    await this.session.send('Fetch.enable', { patterns: [{ urlPattern: '*' }], handleAuthRequests: true })
  }

  ask(gate: NavigationGate | null): void {
    this.gate = gate
    if (gate) this.options.watch.newRun()
  }

  private async signIn(event: Protocol.Fetch.AuthRequiredEvent): Promise<void> {
    const { access } = this.options
    let response: Protocol.Fetch.AuthChallengeResponse = { response: 'Default' }
    if (event.authChallenge.source === 'Proxy' && access) {
      // A second challenge for one request means the secret was not accepted: give up rather than loop.
      response = this.challenged.has(event.requestId)
        ? { response: 'CancelAuth' }
        : { response: 'ProvideCredentials', username: access.username, password: access.password }
      this.challenged.add(event.requestId)
    }
    // The request may be gone by now: a closed tab, a cancelled load.
    await this.session.send('Fetch.continueWithAuth', { requestId: event.requestId, authChallengeResponse: response }).catch(ignore)
  }

  private async paused(event: Protocol.Fetch.RequestPausedEvent): Promise<void> {
    const { requestId } = event
    this.challenged.delete(requestId)
    let allowed = false
    try {
      allowed = event.resourceType === 'Document'
        ? await this.allowsDocument(event)
        : !await this.reachesInward(event)
    } catch {
      // A request that could not be judged is not sent.
    }
    if (!allowed) this.options.refused()
    const reply = allowed
      ? this.session.send('Fetch.continueRequest', { requestId })
      : this.session.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })
    await reply.catch(ignore)
  }

  /** A script, image or fetch of a public page aimed at a local address. A WebSocket is not seen here. */
  private async reachesInward(event: Protocol.Fetch.RequestPausedEvent): Promise<boolean> {
    const to = hostOf(event.request.url)
    if (!to || !await this.leadsInward(to, 'some')) return false
    const { Origin, Referer } = event.request.headers
    // A page can ask for no referrer to be sent, so the frame that asks is looked at too. A source that cannot be
    // told is not let through.
    const from = hostOf(Origin) ?? hostOf(Referer) ?? this.hostAsking(event.frameId)
    return !from || !await this.leadsInward(from, 'every')
  }

  /** Whether a host is on this machine or network, by how it is written or by what it resolves to. A target is
   *  inward when any of its addresses is; a page is only when all of them are. */
  private async leadsInward(host: string, needed: 'some' | 'every'): Promise<boolean> {
    if (isLocal(host)) return true
    if (isIP(bareHost(host))) return false
    const addresses = await this.options.resolver(bareHost(host)).catch(() => [])
    return addresses.length > 0 && addresses[needed](isLocal)
  }

  /** The host of the document in that frame, or of the nearest one around it that has one. */
  private hostAsking(frameId: string): string | null {
    for (let frame = this.tabs.frame(frameId)?.frame; frame; frame = frame.parentFrame() ?? undefined) {
      const host = hostOf(frame.url())
      if (host) return host
    }
    return null
  }

  private async allowsDocument(event: Protocol.Fetch.RequestPausedEvent): Promise<boolean> {
    const placed = await this.place(event.frameId)
    const mover = this.moverOf(event, placed)
    const { gate } = this
    if (!gate || !placed.agents) return this.allowsUnasked(event.request.url, placed, mover)
    this.holding++
    try {
      const { url, method } = event.request
      const byUser = mover.byUser && !await this.couldBeWorkers(url, placed.from)
      const allowed = await gate({
        url, method, from: placed.from, embedded: placed.embedded, byUser, userActed: this.options.watch.userActed,
        sentForm: mover.sentForm,
      })
      if (allowed) this.options.watch.allowed(url)
      return allowed
    } finally {
      this.holding--
    }
  }

  /** With nobody to ask, between runs or in a tab that is not the agent's: a page does not move from outside to an
   *  address on this machine or network. It could be read there later. */
  private async allowsUnasked(url: string, placed: Placed, mover: Mover): Promise<boolean> {
    if (mover.byUser || !mover.byPage) return true
    const to = hostOf(url)
    if (!to || !await this.leadsInward(to, 'some')) return true
    const from = hostOf(placed.from)
    return !!from && this.leadsInward(from, 'every')
  }

  private async couldBeWorkers(url: string, from: string): Promise<boolean> {
    const to = hostOf(url)
    if (!to || !await this.leadsInward(to, 'some')) return false
    const origin = URL.parse(from)?.origin
    return this.options.workers().some((worker) => URL.parse(worker)?.origin === origin)
  }

  private moverOf(event: Protocol.Fetch.RequestPausedEvent, placed: Placed): Mover {
    const load = event.networkId ?? event.requestId
    const started = event.redirectedRequestId ? this.movers.get(load) : undefined
    // A redirect is judged as its start was, but sends the form's fields nowhere anew.
    if (started) return { ...started, sentForm: false }
    const mover = this.options.watch.moverOf(event.frameId, event.request.url, placed.opening)
    if (this.movers.size >= MOVES_KEPT) this.movers.clear()
    this.movers.set(load, mover)
    return mover
  }

  private async place(frameId: string): Promise<Placed> {
    const { agent } = this.tabs
    const owner = this.tabs.byId(frameId) ?? this.tabs.frame(frameId)?.tab
    if (owner) return this.placeIn(owner, frameId !== owner.id)
    // A tab so new it is not known yet, or a frame not yet seen. A frame that cannot be placed is judged.
    const found = await this.session.send('Target.getTargetInfo', { targetId: frameId }).catch(() => null)
    if (found?.targetInfo.type !== 'page') return { agents: true, embedded: true, opening: false, from: agent.page.url() }
    const { openerId } = found.targetInfo
    const from = openerId ? this.tabs.byId(openerId)?.page.url() ?? '' : ''
    return { agents: openerId === agent.id, embedded: false, opening: !!openerId, from }
  }

  private placeIn(owner: Tab, embedded: boolean): Placed {
    const { agent } = this.tabs
    const agents = owner === agent || owner.opener === agent
    const opening = !embedded && !!owner.opener && BLANK.includes(owner.page.url())
    let from = agents ? agent.page.url() : owner.page.url()
    if (opening) from = owner.opener?.page.url() ?? ''
    return { agents, embedded, opening, from }
  }
}
