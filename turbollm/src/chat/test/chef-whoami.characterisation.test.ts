// contract:chef-whoami characterisation (CHEF-C-090.3): remote callers with no valid credential are refused before the
// credential read, as on every other `/api/v1/` route. Passes on the base and after the change.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { chefCases } from './test-support/chef-vectors'
import { daemon, get, INGRESS, remoteToken, TUNNEL_HOST, type VectorCaller, vectorCaller } from './test-support/whoami-callers'

describe('contract:chef-whoami (characterisation)', () => {
  it('CHEF-C-090.3 a remote caller with no credential, a wrong key or a revoked token is refused as on other /api/v1/ routes', async () => {
    const d = daemon()
    const revoked = remoteToken(d, ['config:read'])
    d.store.update((cfg) => {
      cfg.apiKeys = cfg.apiKeys.filter((k) => k.grant?.kind !== 'remote')
    })
    const callers: Record<string, Record<string, string>> = {
      none: { Host: TUNNEL_HOST },
      wrong: { Host: TUNNEL_HOST, Authorization: 'Bearer tllm-notakeynotakeynotakeynotakeynotakey00' },
      revoked,
    }
    for (const [name, headers] of Object.entries(callers)) {
      const whoami = await get(d, INGRESS, headers)
      const other = await get(d, INGRESS, headers, '/api/v1/conversations')
      assert.equal(whoami.status, 401, `${name}: ${whoami.text.slice(0, 120)}`)
      assert.deepEqual({ status: whoami.status, body: whoami.text }, { status: other.status, body: other.text }, name)
    }
  })
})

describe('vector chef_config_access (credential read refusals, characterisation)', () => {
  const refused = chefCases<{ caller: VectorCaller }, { answer: unknown }>('chef_config_access').filter((c) => c.expect.answer === 'refused_as_other_routes')
  for (const c of refused) {
    it(`CHEF-C-090.3 ${c.id} ${c.note}`, async () => {
      const { d, socket, headers } = vectorCaller(c.input.caller)
      const whoami = await get(d, socket, headers)
      const other = await get(d, socket, headers, '/api/v1/conversations')
      assert.equal(whoami.status, 401)
      assert.deepEqual(whoami, other)
    })
  }
})
