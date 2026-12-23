// Allow, ask or block for an address the agent's tab would load.
import { bareHost, isPrivateHost, isThisMachine, isTurboLlmAddress, type OwnAddressList } from './net-address'

export interface NavigationDecision {
  decision: 'allow' | 'ask' | 'block'
}

const DEFAULT_PORT: Record<string, number> = { 'http:': 80, 'https:': 443 }

export function webAddress(url: string): URL | null {
  const parsed = URL.parse(url)
  return parsed && parsed.protocol in DEFAULT_PORT ? parsed : null
}

export function portOf(url: URL): number {
  return url.port ? Number(url.port) : DEFAULT_PORT[url.protocol]
}

/** Host and port written together in a task, with or without a scheme. */
const WRITTEN = /(https?:\/\/)?(\[[0-9a-f:.]+\]|[a-z0-9_-]+(?:\.[a-z0-9_-]+)*)(?::(\d{1,5}))?/gi

/** True when the task writes this exact host and port. No port written means the default web port. */
function isNamed(url: URL, task: string): boolean {
  const host = bareHost(url.hostname)
  for (const [, scheme, written, port] of task.matchAll(WRITTEN)) {
    if (bareHost(written) !== host) continue
    const fallback = scheme ? DEFAULT_PORT[`${scheme.slice(0, -3).toLowerCase()}:`] : DEFAULT_PORT[url.protocol]
    if ((port ? Number(port) : fallback) === portOf(url)) return true
  }
  return false
}

export function decideNavigation(input: {
  url: string
  task: string
  own: OwnAddressList
  /** What the host resolves to, when the caller looked it up. */
  resolved?: readonly string[]
}): NavigationDecision {
  const url = webAddress(input.url)
  if (!url) return { decision: 'block' }
  const resolved = input.resolved ?? []
  if (isTurboLlmAddress(url.hostname, portOf(url), input.own, resolved)) return { decision: 'block' }
  const local = isThisMachine(url.hostname, input.own) || isPrivateHost(url.hostname)
    || resolved.some((address) => isThisMachine(address, input.own) || isPrivateHost(address))
  return { decision: local && !isNamed(url, input.task) ? 'ask' : 'allow' }
}
