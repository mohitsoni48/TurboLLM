// The real RequestGuard and NavigationWatch over stand-in protocol sessions: what a vector says a page or a user does is
// announced to them as the browser would announce it, and their answer to the held request is recorded. No browser, no
// port and no network.
import { setTimeout as sleep } from 'node:timers/promises'
import type { NavigationGate } from '../../computer/ports'
import { loadComputer } from './computer-load'

type Listener = (event: any) => void

/** A protocol session that records what is sent and lets a test raise events. */
function session() {
  const listeners = new Map<string, Listener>()
  const sent: { method: string; params: any }[] = []
  return {
    sent,
    on: (event: string, listener: Listener) => { listeners.set(event, listener) },
    send: async (method: string, params?: unknown) => { sent.push({ method, params }) },
    emit: (event: string, payload: unknown) => listeners.get(event)?.(payload),
    connection: () => undefined,
  }
}

export interface GuardWorld {
  resolver: (host: string) => Promise<string[]>
  /** The address of the page in the agent's tab. */
  page: string
  /** Addresses of the service workers running. */
  workers?: string[]
}

const TAB = 'agent-tab'
let requests = 0

export async function guardOver(world: GuardWorld) {
  const { RequestGuard } = await loadComputer('request-guard')
  const { NavigationWatch } = await loadComputer('navigation-watch')
  const fetching = session()
  const pageSession = session()
  const watch = new NavigationWatch(() => false)
  watch.start({ connection: () => ({ on: (_: string, attached: Listener) => attached(pageSession) }) })
  const tab = { id: TAB, opener: null, page: { url: () => world.page } }
  const tabs = { agent: tab, byId: (id: string) => (id === TAB ? tab : undefined), frame: () => null }
  const guard = new RequestGuard(fetching, tabs, {
    access: null, resolver: world.resolver, watch, workers: () => world.workers ?? [], refused: () => {},
  })
  await guard.start()

  /** Raises one held request. `sent` reads what was answered so far: undefined while it is still held. */
  function hold(url: string, resourceType: string, headers: Record<string, string> = {}) {
    const requestId = `r${++requests}`
    fetching.emit('Fetch.requestPaused', {
      requestId, frameId: TAB, resourceType, request: { url, method: 'GET', headers },
    })
    const sent = (): 'send' | 'refuse' | undefined => {
      const reply = fetching.sent.find((s) => s.params?.requestId === requestId)
      if (!reply) return undefined
      return reply.method === 'Fetch.continueRequest' ? 'send' : 'refuse'
    }
    const settled = async (ms = 2_000) => {
      for (const end = performance.now() + ms; !sent() && performance.now() < end; ) await sleep(5)
      return sent()
    }
    return { sent, settled }
  }

  /** The browser's announcements of a move of the agent's tab, before its request is held. */
  function announce(by: 'page' | 'user-typed' | 'history', url: string) {
    if (by === 'page') {
      pageSession.emit('Page.frameRequestedNavigation', {
        frameId: TAB, url, disposition: 'currentTab', reason: 'scriptInitiated',
      })
    }
    const navigationType = by === 'history' ? 'historyDifferentDocument' : 'differentDocument'
    pageSession.emit('Page.frameStartedNavigating', { frameId: TAB, url, navigationType })
  }

  const arrive = () => pageSession.emit('Page.frameNavigated', { frame: { id: TAB } })

  return { ask: (gate: NavigationGate | null) => guard.ask(gate), hold, announce, arrive, watch }
}
