// Builds Computer for a running daemon: the real adapters, the proxy its browser goes through, and what counts as
// TurboLLM's own address. Not used on Android, which has no desktop browser to drive.
import type { Server } from 'node:http'
import type { Config } from '../config/config'
import type { Deps } from '../deps'
import { getAdvertisedHost } from '../net'
import { heldPorts } from '../util/server-ports'
import { createAgentModel } from './agent-model'
import { hasDesktopSession } from './availability'
import { BrowserGateway, pinnedResolver, resolveHost } from './browser-gateway'
import { createBrowserLauncher } from './browser-launcher'
import { createBrowserLocator } from './browser-locator'
import { createWin32Desktop } from './desktop-win32'
import { createX11Desktop } from './desktop-x11'
import { type ComputerService, createComputerService } from './computer-service'
import { ownAddresses } from './own-addresses'
import type { ComputerPorts } from './ports'
import { systemClock } from './timing'

export interface DaemonComputer {
  service: ComputerService
  /** Puts the browser's proxy in front of the app on a listener. Every listener the daemon binds needs it. */
  attach(listener: Server): void
  shutdown(): Promise<void>
}

function publishedAddresses(config: Config, deps: Deps): (string | null | undefined)[] {
  const remote = config.remoteAccess
  return [
    deps.remote?.url(), remote.lastUrl, remote.cloudflare.hostname, remote.ngrok.domain, remote.custom.publicUrl,
    getAdvertisedHost()?.host,
  ]
}

export function createDaemonComputer(
  deps: Deps,
  /** The port the app is configured for, until the listener has bound. */
  configuredPort: () => number,
  overrides: Partial<ComputerPorts> = {},
): DaemonComputer {
  const appPort = () => deps.bindPort ?? configuredPort()
  const addresses = overrides.ownAddresses ?? ownAddresses({
    appPort,
    serverPorts: heldPorts,
    publishedAddresses: () => publishedAddresses(deps.store.snapshot(), deps),
  })
  // One resolver for the proxy, the guard and the run, so that all three see the same answer.
  const resolver = pinnedResolver(overrides.resolver ?? resolveHost)
  const gateway = new BrowserGateway({ ownAddresses: addresses, resolver }, appPort)
  // Screen control is the host's own: Windows through PowerShell, X11 on Linux. Elsewhere it says why it cannot.
  const desktop = process.platform === 'win32' ? createWin32Desktop() : createX11Desktop()
  const service = createComputerService({
    store: deps.store,
    model: createAgentModel(deps),
    desktopAvailable: hasDesktopSession,
    desktop,
    locator: createBrowserLocator(),
    launcher: createBrowserLauncher({ extraArgs: [], gateway, resolver }),
    clock: systemClock,
    ...overrides,
    ownAddresses: addresses,
    resolver,
  })
  service.markInterrupted()
  return {
    service,
    attach: (listener) => gateway.attach(listener),
    shutdown: async () => {
      try {
        await service.shutdown()
      } finally {
        gateway.close()
      }
    },
  }
}
