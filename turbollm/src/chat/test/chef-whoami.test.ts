// contract:chef-whoami (RP-46, CHEF-C-090, CHEF-C-109): `GET /api/v1/auth/whoami` through the real createApp, for
// each caller lanAuth admits or refuses: the host's own page, a remote-access token (its grant's list), an identity
// login of remote access, an API key with no grant over the LAN and a peer on an open LAN (every capability the daemon
// defines, CHEF-PLAN-SF-7), and remote callers with no valid credential (refused as on other `/api/v1/` routes). The
// route does not exist on the base, so the answering cases fail there; CHEF-C-090.3 is characterisation.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { LINK_CAPABILITIES } from '../../link/types'
import { capabilities, daemon, EVERY, get, INGRESS, LAN, LOOPBACK, RAW_KEY, remoteToken, TUNNEL_HOST } from './test-support/whoami-callers'
import { chefCases } from './test-support/chef-vectors'
import { type VectorCaller, vectorCaller } from './test-support/whoami-callers'

describe('contract:chef-whoami', () => {
  it("CHEF-C-090.1 the host's own page gets a list holding config:write (every capability the daemon defines)", async () => {
    const list = capabilities(await get(daemon(), LOOPBACK, { Host: '127.0.0.1:6996' }))
    assert.ok(list.includes('config:write'), String(list))
    assert.deepEqual(list, EVERY)
  })

  it('CHEF-C-090.2 a remote token granted config:read only gets a list holding config:read and not config:write', async () => {
    const d = daemon()
    const list = capabilities(await get(d, INGRESS, remoteToken(d, ['config:read'])))
    assert.deepEqual(list, ['config:read'])
  })

  it('CHEF-C-090.4 the answer holds the capabilities list and no token, key or secret', async () => {
    const d = daemon()
    const headers = remoteToken(d, ['config:read', 'media:generate'])
    const token = headers.Authorization.slice('Bearer '.length)
    const answer = await get(d, INGRESS, headers)
    capabilities(answer)
    assert.deepEqual(Object.keys(JSON.parse(answer.text) as object), ['capabilities'])
    for (const secret of [token, token.slice(0, 12), RAW_KEY, RAW_KEY.slice(0, 12)]) assert.ok(!answer.text.includes(secret), `the answer holds ${secret.slice(0, 8)}...`)
    const host = await get(d, LOOPBACK, { Host: '127.0.0.1:6996' })
    assert.deepEqual(Object.keys(JSON.parse(host.text) as object), ['capabilities'])
    assert.ok(!host.text.includes(RAW_KEY.slice(0, 12)), 'the host answer holds no key prefix')
  })

  it('CHEF-C-090.5 a caller admitted by an identity login of remote access gets every capability', async () => {
    const list = capabilities(await get(daemon(), INGRESS, { Host: TUNNEL_HOST, 'Tailscale-User-Login': 'bob@example.com' }))
    assert.deepEqual(list, EVERY)
  })

  it('CHEF-C-090.6 an API key with no capability grant over the LAN gets every capability', async () => {
    const d = daemon((c) => {
      c.daemon.lanBind = true
      c.daemon.requireApiKey = true
    })
    assert.deepEqual(capabilities(await get(d, LAN, { Host: '192.168.1.20:6996', Authorization: `Bearer ${RAW_KEY}` })), EVERY)
  })

  it('CHEF-C-090.7 a peer without a key admitted on an open LAN gets every capability', async () => {
    const d = daemon((c) => {
      c.daemon.lanBind = true
      c.daemon.requireApiKey = false
    })
    assert.deepEqual(capabilities(await get(d, LAN, { Host: '192.168.1.20:6996' })), EVERY)
  })

  it('CHEF-C-090.8 a remote token whose grant holds no config: capability is answered with its grant list, not refused', async () => {
    const d = daemon()
    assert.deepEqual(capabilities(await get(d, INGRESS, remoteToken(d, ['media:generate', 'models:use']))), ['media:generate', 'models:use'])
  })

  it('CHEF-C-090.8 a models:use token whose settings read is refused for a missing capability is answered its grant list by the credential read', async () => {
    const d = daemon()
    const modelsUse = remoteToken(d, ['models:use'])
    const settings = await get(d, INGRESS, modelsUse, '/api/v1/settings')
    assert.equal(settings.status, 403, `the settings read: ${settings.text}`)
    assert.equal((JSON.parse(settings.text) as { error: { capability?: string } }).error.capability, 'config:read')
    assert.deepEqual(capabilities(await get(d, INGRESS, modelsUse)), ['models:use'])
  })
})

interface WhoamiCase {
  caller: VectorCaller
  defined: string[]
}

describe('vector chef_config_access (credential read)', () => {
  const VECTOR_CRITERION: Record<VectorCaller['kind'], string> = {
    host_page: 'CHEF-C-090.1',
    remote_token: 'CHEF-C-090.2',
    identity_login: 'CHEF-C-090.5',
    lan_key_without_grant: 'CHEF-C-090.6',
    open_lan_peer: 'CHEF-C-090.7',
    no_credential: 'CHEF-C-090.3',
    revoked_token: 'CHEF-C-090.3',
  }
  const answered = chefCases<WhoamiCase, { answer: { capabilities: string[] } | string }>('chef_config_access').filter((c) => 'caller' in c.input && typeof c.expect.answer !== 'string')
  for (const c of answered) {
    const criterion = c.input.caller.kind === 'remote_token' && !c.input.caller.grant?.some((g) => g.startsWith('config:')) ? 'CHEF-C-090.8' : VECTOR_CRITERION[c.input.caller.kind]
    it(`${criterion} ${c.id} ${c.note}`, async () => {
      assert.deepEqual([...LINK_CAPABILITIES].sort(), [...c.input.defined].sort(), 'the defined list is the daemon capability set')
      const { d, socket, headers } = vectorCaller(c.input.caller)
      assert.deepEqual(capabilities(await get(d, socket, headers)), [...(c.expect.answer as { capabilities: string[] }).capabilities].sort())
    })
  }
})
