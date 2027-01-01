// The callers of contract:chef-whoami (CHEF-C-090): the real createApp over deps holding only what lanAuth and the
// credential read touch, as server.settings-gate.test.ts builds them, and the sockets each caller arrives on.
import assert from 'node:assert/strict'
import { hashKey, provisionRemoteApiKey } from '../../../auth'
import { type Config, defaultConfig } from '../../../config/config'
import type { Deps } from '../../../deps'
import { LINK_CAPABILITIES, type LinkCapability } from '../../../link/types'
import { createApp } from '../../../server'
import { tmpDir } from '../../../test-support/tmp'

export const WHOAMI = '/api/v1/auth/whoami'
export const INGRESS_PORT = 6997
export const TUNNEL_HOST = 'box.tail1234.ts.net'
export const RAW_KEY = 'tllm-whoamiwhoamiwhoamiwhoamiwhoamiwhoa1'

export type Socket = { localPort: number; remoteAddress: string }
export const INGRESS: Socket = { localPort: INGRESS_PORT, remoteAddress: '127.0.0.1' }
export const LAN: Socket = { localPort: 6996, remoteAddress: '192.168.1.50' }
export const LOOPBACK: Socket = { localPort: 6996, remoteAddress: '127.0.0.1' }

/** The daemon's deps with only what lanAuth and the credential read touch, as server.settings-gate.test.ts builds them. */
export function daemon(mutate: (cfg: Config) => void = () => {}): Deps {
  const cfg = defaultConfig()
  cfg.apiKeys.push({ id: 'k1', name: 'mine', hash: hashKey(RAW_KEY), prefix: RAW_KEY.slice(0, 12), createdAt: '', lastUsedAt: null })
  cfg.remoteAccess.provider = 'tailscale-serve'
  mutate(cfg)
  const dir = tmpDir('chef-whoami-')
  return {
    version: 'test',
    store: { snapshot: () => cfg, read: () => cfg, update: (fn: (c: Config) => void) => fn(cfg), dir: () => dir },
    db: new Proxy({}, { get: () => () => [] }),
    telemetry: { firstUse: () => {}, useFeature: () => {} },
    manager: { status: () => ({ state: 'stopped', model: null }) },
    remote: { ingressPort: () => INGRESS_PORT, activeProvider: () => cfg.remoteAccess.provider, url: () => `https://${TUNNEL_HOST}`, state: () => ({ kind: 'connected' }) },
  } as unknown as Deps
}

export async function get(d: Deps, socket: Socket, headers: Record<string, string>, path = WHOAMI): Promise<{ status: number; text: string }> {
  const res = await createApp(d).request(path, { method: 'GET', headers: { 'Sec-Fetch-Site': 'same-origin', ...headers } }, { incoming: { socket: { ...socket, remotePort: 55_555, remoteFamily: 'IPv4' } } } as never)
  return { status: res.status, text: await res.text() }
}

export function capabilities(answer: { status: number; text: string }): string[] {
  assert.equal(answer.status, 200, `the credential read answers: ${answer.status} ${answer.text.slice(0, 200)}`)
  const body = JSON.parse(answer.text) as { capabilities?: unknown }
  assert.ok(Array.isArray(body.capabilities), `the answer holds a capabilities list: ${answer.text}`)
  return [...(body.capabilities as string[])].sort()
}

export const EVERY = [...LINK_CAPABILITIES].sort()

export function remoteToken(d: Deps, granted: LinkCapability[]): Record<string, string> {
  return { Host: TUNNEL_HOST, Authorization: `Bearer ${provisionRemoteApiKey(d, { kind: 'remote', capabilities: granted })}` }
}

/** One caller of vector chef_config_access (ca-009 to ca-017): its deps and the request headers and socket it sends. */
export interface VectorCaller {
  kind: 'host_page' | 'remote_token' | 'no_credential' | 'revoked_token' | 'identity_login' | 'lan_key_without_grant' | 'open_lan_peer'
  grant?: LinkCapability[]
}

export function vectorCaller(caller: VectorCaller): { d: Deps; socket: Socket; headers: Record<string, string> } {
  const lan = caller.kind === 'lan_key_without_grant' || caller.kind === 'open_lan_peer'
  const d = daemon((c) => {
    if (!lan) return
    c.daemon.lanBind = true
    c.daemon.requireApiKey = caller.kind === 'lan_key_without_grant'
  })
  switch (caller.kind) {
    case 'host_page':
      return { d, socket: LOOPBACK, headers: { Host: '127.0.0.1:6996' } }
    case 'remote_token':
      return { d, socket: INGRESS, headers: remoteToken(d, caller.grant ?? []) }
    case 'revoked_token': {
      const headers = remoteToken(d, ['config:read'])
      d.store.update((cfg) => {
        cfg.apiKeys = cfg.apiKeys.filter((k) => k.grant?.kind !== 'remote')
      })
      return { d, socket: INGRESS, headers }
    }
    case 'no_credential':
      return { d, socket: INGRESS, headers: { Host: TUNNEL_HOST } }
    case 'identity_login':
      return { d, socket: INGRESS, headers: { Host: TUNNEL_HOST, 'Tailscale-User-Login': 'bob@example.com' } }
    case 'lan_key_without_grant':
      return { d, socket: LAN, headers: { Host: '192.168.1.20:6996', Authorization: `Bearer ${RAW_KEY}` } }
    case 'open_lan_peer':
      return { d, socket: LAN, headers: { Host: '192.168.1.20:6996' } }
  }
}
