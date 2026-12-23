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

/** A script, image or fetch of a public page aimed at a local address. A WebSocket is not seen here. */
function reachesInward(event: Protocol.Fetch.RequestPausedEvent): boolean {
  if (event.resourceType === 'Document') return false
  const source = event.request.headers.Origin ?? event.request.headers.Referer
  const from = source ? URL.parse(source) : null
  const to = URL.parse(event.request.url)
  return !!from?.hostname && !!to?.hostname && !isLocal(from.hostname) && isLocal(to.hostname)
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
      allowed = !reachesInward(event) && await this.allowsDocument(event)
    } catch {
      // A request that could not be judged is not sent.
    }
    if (!allowed) this.refused()
    const reply = allowed
      ? this.session.send('Fetch.continueRequest', { requestId })
      : this.session.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })
    await reply.catch(ignore)
  }

  private async allowsDocument(event: Protocol.Fetch.RequestPausedEvent): Promise<boolean> {
    const { gate } = this
    if (!gate || event.resourceType !== 'Document') return true
    const tab = await this.agentTabOf(event.frameId)
    if (!tab) return true
    this.holding++
    try {
      return await gate({ url: event.request.url, method: event.request.method, from: tab.page.url() })
    } finally {
      this.holding--
    }
  }

  /** The agent's tab when `frameId` is its main frame, or that of a tab it is opening. */
  private async agentTabOf(frameId: string): Promise<Tab | null> {
    const { agent } = this.tabs
    if (frameId === agent.id || this.tabs.byId(frameId)?.opener === agent) return agent
    // A tab so new it is not known yet. A frame inside a page has no target, which the browser answers as an error.
    const found = await this.session.send('Target.getTargetInfo', { targetId: frameId }).catch(() => null)
    return found?.targetInfo.openerId === agent.id ? agent : null
  }
}
