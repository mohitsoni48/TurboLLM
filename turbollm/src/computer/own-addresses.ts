// Every address TurboLLM answers on, read afresh for each request: an engine can start, and remote access can be
// turned on, after the browser has.
import { hostname, networkInterfaces } from 'node:os'
import type { OwnAddressList } from './net-address'

export interface OwnAddressSources {
  /** The port the app is served on. */
  appPort: () => number
  /** Ports of the servers TurboLLM started (engines, speech, the remote-access ingress). */
  serverPorts: () => readonly (number | null | undefined)[]
  /** Addresses TurboLLM is published under, as URLs or bare host names. */
  publishedAddresses: () => readonly (string | null | undefined)[]
}

function hostOf(address: string): string | null {
  const url = URL.parse(address.includes('://') ? address : `http://${address}`)
  return url?.hostname || null
}

function machineNames(): string[] {
  const addresses = Object.values(networkInterfaces()).flatMap((all) => all ?? []).map((i) => i.address.split('%')[0])
  const name = hostname()
  return [name, `${name}.local`, ...addresses]
}

export function ownAddresses(sources: OwnAddressSources): () => OwnAddressList {
  return () => ({
    appPort: sources.appPort(),
    enginePorts: sources.serverPorts().filter((port): port is number => !!port),
    publishedHosts: sources.publishedAddresses().flatMap((address) => (address ? hostOf(address) ?? [] : [])),
    machineNames: machineNames(),
  })
}
