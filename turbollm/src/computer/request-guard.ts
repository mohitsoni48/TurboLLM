// Every request the browser makes passes here once, before it is sent: the proxy's sign-in is answered, a page load
// of the agent's tab is put to the run, and a public page is kept from calling addresses on this machine or network.
// What the browser may reach at all is decided by browser-gateway.ts, not here.
import { isIP } from 'node:net'
import { ignore } from './ignore'
import type { CDPSession, Protocol } from 'puppeteer-core'
import type { GatewayAccess } from './browser-gateway'
import { bareHost, isLoopbackAddress, isPrivateHost } from './net-address'
import type { Tabs, Tab } from './browser-tabs'
import type { NavigationGate } from './ports'

const isLocal = (host: string) => isLoopbackAddress(host) || isPrivateHost(host)

/** The host of a web address, or null: `about:blank`, `data:` and the header value `null` name none. */
const hostOf = (address: string | undefined): string | null => URL.parse(address ?? '')?.hostname || null

interface AgentFrame {
  tab: Tab
  embedded: boolean
  /** The tab that is loading, when it is one the agent's page opened and it has no page yet. */
  opening: boolean
}

interface Mover {
  byUser: boolean
  userActed: boolean
}

export interface GuardOptions {
  access: GatewayAccess | null
  resolver: (host: string) => Promise<string[]>
  refused: () => void
}

const MOVES_KEPT = 200

export class RequestGuard {
  gate: NavigationGate | null = null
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
      allowed = !await this.reachesInward(event) && await this.allowsDocument(event)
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
    if (event.resourceType === 'Document') return false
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
    const { gate } = this
    if (!gate || event.resourceType !== 'Document') return true
    const target = await this.agentFrame(event.frameId)
    if (!target) return true
    this.holding++
    try {
      const { url, method } = event.request
      const mover = await this.moverOf(event, target)
      return await gate({ url, method, from: target.tab.page.url(), embedded: target.embedded, ...mover })
    } finally {
      this.holding--
    }
  }

  private async moverOf(event: Protocol.Fetch.RequestPausedEvent, target: AgentFrame): Promise<Mover> {
    const load = event.networkId ?? event.requestId
    const started = event.redirectedRequestId ? this.movers.get(load) : undefined
    if (started) return started
    const { tab } = target
    // What the page's session had to say before this request has arrived once it answers.
    await tab.session.send('Page.getFrameTree')
    const own = this.tabs.byId(event.frameId)
    const link = tab.clickedLinks.has(event.request.url.split('#')[0])
    const byPage = tab.pageAsked || target.opening || (own?.pageAsked ?? false)
    const mover = { byUser: !this.tabs.acting && (link || !byPage), userActed: tab.userActed }
    if (!target.embedded) tab.pageAsked = false
    if (this.movers.size >= MOVES_KEPT) this.movers.clear()
    this.movers.set(load, mover)
    return mover
  }

  /** The agent's tab when `frameId` is a frame of it or of a tab it is opening; null when it is another tab's. */
  private async agentFrame(frameId: string): Promise<AgentFrame | null> {
    const { agent } = this.tabs
    const owner = this.tabs.byId(frameId) ?? this.tabs.frame(frameId)?.tab
    if (owner) {
      if (owner !== agent && owner.opener !== agent) return null
      // A tab the page opened has not asked for anything itself: its first load is the opener's doing.
      const opening = owner !== agent && ['', 'about:blank'].includes(owner.page.url())
      return { tab: agent, embedded: frameId !== owner.id, opening }
    }
    // A tab so new it is not known yet, or a frame not yet seen. A frame that cannot be placed is judged.
    const found = await this.session.send('Target.getTargetInfo', { targetId: frameId }).catch(() => null)
    if (found?.targetInfo.type !== 'page') return { tab: agent, embedded: true, opening: false }
    return found.targetInfo.openerId === agent.id ? { tab: agent, embedded: false, opening: true } : null
  }
}
