// The made-up names the page tests give other machines: the browser is sent to the fixtures for each of them, while
// TurboLLM is told the address the test chose.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { machinesNamed, PUBLIC_ADDRESS } from './computer-world'

test('a made-up name reaches the fixtures and resolves to the address the test chose', async () => {
  const { hostRules, resolver } = machinesNamed({ 'private.test': ['192.168.1.1'] })
  assert.equal(hostRules, 'MAP public.test 127.0.0.1, MAP private.test 127.0.0.1')
  assert.deepEqual(await resolver('private.test'), ['192.168.1.1'])
  assert.deepEqual(await resolver('public.test'), [PUBLIC_ADDRESS])
})
