// The credential identity an API job records, per caller kind (MGAP-C-010.1, MGAP-C-050.3, MGAP-C-102, MGAP-C-109;
// SF-69, owner decision: recommended option): a loopback request with no key records `owner`, an ungranted key and a
// remote credential record their key ID. Two ungranted keys are therefore two callers for Idempotency-Key.
import assert from 'node:assert/strict'
import test from 'node:test'
import { bootApiWorld, HELD, jobStatus, turbollmOf } from './test-support/jobs-api'

const GENERATIONS = '/v1/images/generations'

test('MGAP-C-010.1 SF-69 an image job records owner for loopback, the key ID for an ungranted key and for a remote credential', async (t) => {
  const world = await bootApiWorld(t)
  const ungranted = world.ungranted()
  const remote = world.remote(['media:generate'])
  for (const [what, client, identity] of [
    ['loopback', world.loopback, 'owner'],
    ['ungranted key', ungranted.client, ungranted.keyId],
    ['remote credential', remote.client, remote.keyId],
  ] as const) {
    const answer = await client.json('POST', GENERATIONS, { prompt: `as ${what}` }).answer
    const { record } = await jobStatus(world, turbollmOf(answer).job_id)
    assert.equal(record.credential, identity, `${what} records ${identity}`)
    assert.equal(record.origin.kind, 'api')
  }
})

test('MGAP-C-050.3 SF-69 the same Idempotency-Key from two ungranted keys makes two jobs', async (t) => {
  const world = await bootApiWorld(t, { scripts: [HELD, HELD] })
  const first = world.ungranted().client
  const second = world.ungranted().client
  const one = await first.json('POST', '/v1/videos', { prompt: 'waves' }, { 'Idempotency-Key': 'shared' }).answer
  const two = await second.json('POST', '/v1/videos', { prompt: 'waves' }, { 'Idempotency-Key': 'shared' }).answer
  assert.equal(one.status, 200, `the first key answered ${one.status} ${one.text.slice(0, 300)}`)
  assert.equal(two.status, 200, `the second key answered ${two.status} ${two.text.slice(0, 300)}`)
  assert.notEqual(two.body.id, one.body.id, 'each key gets its own video')
})
