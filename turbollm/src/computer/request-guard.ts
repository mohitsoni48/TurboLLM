// Every request the browser makes passes here once, before it is sent: the proxy's sign-in is answered, a page load
// of the agent's tab is put to the run, and a public page is kept from calling addresses on this machine or network.
// What the browser may reach at all is decided by browser-gateway.ts, not here.
import { ignore } from './ignore'
import type { CDPSession, Protocol } from 'puppeteer-core'
import type { GatewayAccess } from './browser-gateway'
import { isLoopbackAddress, isPrivateHost } from './net-address'
import type { Tabs, Tab } from './browser-tabs'
import type { NavigationGate } from './ports'

const isLocal = (host: string) => isLoopbackAddress(host) || isPrivateHost(host)

/** The host of a web address, or null: `about:blank`, `data:` and the header value `null` name none. */
const hostOf = (address: string | undefined): string | null => URL.parse(address ?? '')?.hostname || null

interface AgentFrame {
  tab: Tab
  embedded: boolean
}

export class RequestGuard {
  gate: NavigationGate | null = null
  /** Page loads waiting for the gate. */
  holding = 0
  private readonly challenged = new Set<string>()

  constructor(
    private readonly session: CDPSession,
    private readonly tabs: Tabs,
    private readonly access: GatewayAccess | null,
    private readonly refused: () => void,
  ) {}

  async start(): Promise<void> {
    this.session.on('Fetch.requestPaused', (event) => { void this.paused(event) })
    this.session.on('Fetch.authRequired', (event) => { void this.signIn(event) })
    await this.session.send('Fetch.enable', { patterns: [{ urlPattern: '*' }], handleAuthRequests: true })
  }

  private async signIn(event: Protocol.Fetch.AuthRequiredEvent): Promise<void> {
    const { access } = this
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
      allowed = !this.reachesInward(event) && await this.allowsDocument(event)
    } catch {
      // A request that could not be judged is not sent.
    }
    if (!allowed) this.refused()
    const reply = allowed
      ? this.session.send('Fetch.continueRequest', { requestId })
      : this.session.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })
    await reply.catch(ignore)
  }

  /** A script, image or fetch of a public page aimed at a local address. A WebSocket is not seen here. */
  private reachesInward(event: Protocol.Fetch.RequestPausedEvent): boolean {
    if (event.resourceType === 'Document') return false
    const to = hostOf(event.request.url)
    if (!to || !isLocal(to)) return false
    const { Origin, Referer } = event.request.headers
    // A page can ask for no referrer to be sent, so the frame that asks is looked at too. A source that cannot be
    // told is not let through.
    const from = hostOf(Origin) ?? hostOf(Referer) ?? this.hostAsking(event.frameId)
    return !from || !isLocal(from)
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
      return await gate({ url, method, from: target.tab.page.url(), embedded: target.embedded })
    } finally {
      this.holding--
    }
  }

  /** The agent's tab when `frameId` is a frame of it or of a tab it is opening; null when it is another tab's. */
  private async agentFrame(frameId: string): Promise<AgentFrame | null> {
    const { agent } = this.tabs
    const owner = this.tabs.byId(frameId) ?? this.tabs.frame(frameId)?.tab
    if (owner) return owner === agent || owner.opener === agent ? { tab: agent, embedded: frameId !== owner.id } : null
    // A tab so new it is not known yet, or a frame not yet seen. A frame that cannot be placed is judged.
    const found = await this.session.send('Target.getTargetInfo', { targetId: frameId }).catch(() => null)
    if (found?.targetInfo.type !== 'page') return { tab: agent, embedded: true }
    return found.targetInfo.openerId === agent.id ? { tab: agent, embedded: false } : null
  }
}
