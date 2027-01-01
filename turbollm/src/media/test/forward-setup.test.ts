// flow:mgen-forward-setup-failures (checks.md), on the link-pair: with the forwarding backend selected, no link chosen,
// the chosen link offline, or a link token without `media:generate` are each named in the refusal and in
// availability, and nothing is queued on F or on H (MGEN-C-006.1, MGEN-C-006.2, MGEN-C-006.3; vectors
// mgen_availability av-008, av-009, av-010).
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-timeout=180000 src/media/test/forward-setup.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LINK_PRESETS } from '../../link/capabilities'
import { bootLinkPair, HOST_MACHINE, type LinkPair } from './test-support/forward-pair'
import { textToImage } from './test-support/media-daemon'
import { specStrings } from './test-support/vectors'

const STRINGS = specStrings()
const FORWARDED_JOBS = '/api/link/v1/media-generation/jobs'

/** H's queue as its owner sees it: phase-independent counts that a forwarded job would change. */
async function hostQueue(pair: LinkPair): Promise<{ queued: number; jobs: number }> {
  const queue = await pair.host.client.queue()
  assert.equal(queue.status, 200, `H's queue snapshot answered ${queue.status}: ${JSON.stringify(queue.body)}`)
  return { queued: queue.body.queued, jobs: queue.body.jobs.length }
}

/** Nothing queued anywhere: F's own queue is empty and H received no forwarded submission. */
async function assertNothingQueued(pair: LinkPair, hostBefore: { queued: number; jobs: number }): Promise<void> {
  const phoneQueue = await pair.forwarder.client.queue()
  assert.equal(phoneQueue.status, 200, `F's queue snapshot answered ${phoneQueue.status}`)
  assert.equal(phoneQueue.body.jobs.length, 0, "F's own queue holds no job")
  assert.deepEqual(await hostQueue(pair), hostBefore, "H's queue is unchanged")
  assert.equal(pair.hostBackend.accepted.length, 0, "H's backend received no job")
  assert.equal(pair.proxy.requestsTo(FORWARDED_JOBS, 'POST').length, 0, 'no submission reached H')
}

test('MGEN-C-006.1 with no link chosen, a submission and availability on the forwarding device read forward_not_configured', async () => {
  const pair = await bootLinkPair({ linkChosen: false })
  try {
    const before = await hostQueue(pair)
    const answer = await pair.forwarder.client.submit(textToImage('fox'))
    assert.equal(answer.failure?.category, 'forward_not_configured', `refused: ${answer.status} ${JSON.stringify(answer.body)}`)
    assert.equal(answer.failure?.reason, STRINGS['mgen.setup.forward_not_configured'])
    const availability = await pair.forwarder.client.availability()
    assert.equal(availability.body.state, 'forward_not_configured', `availability: ${JSON.stringify(availability.body)}`)
    assert.match(JSON.stringify(availability.body), /open_link_settings/, 'the setup action opens Settings > Media generation')
    await assertNothingQueued(pair, before)
  } finally {
    await pair.stop()
  }
})

test("MGEN-C-006.2 with the chosen link offline, a submission is refused forward_unreachable naming the host's machine", async () => {
  const pair = await bootLinkPair()
  try {
    const before = await hostQueue(pair)
    pair.proxy.cut()
    const answer = await pair.forwarder.client.submit(textToImage('fox'))
    assert.equal(answer.failure?.category, 'forward_unreachable', `refused: ${answer.status} ${JSON.stringify(answer.body)}`)
    assert.equal(answer.failure?.reason, STRINGS['mgen.error.forward_unreachable'].replace('{machine}', HOST_MACHINE))
    const availability = await pair.forwarder.client.availability()
    assert.equal(availability.body.state, 'forward_unreachable', `availability: ${JSON.stringify(availability.body)}`)
    pair.proxy.restore()
    await assertNothingQueued(pair, before)
  } finally {
    await pair.stop()
  }
})

test("MGEN-C-006.3 with a link token lacking media:generate, a submission is refused forward_forbidden and H's queue is unchanged", async () => {
  // The server preset never gains `media:generate`; the full preset without it would be upgraded at boot (MGEN-C-070.6).
  const grant = [...LINK_PRESETS.server]
  assert.ok(!grant.includes('media:generate'), 'the token lacks media:generate')
  const pair = await bootLinkPair({ grant })
  try {
    const before = await hostQueue(pair)
    const answer = await pair.forwarder.client.submit(textToImage('fox'))
    assert.equal(answer.failure?.category, 'forward_forbidden', `refused: ${answer.status} ${JSON.stringify(answer.body)}`)
    assert.equal(answer.failure?.reason, STRINGS['mgen.error.forward_forbidden'].replace('{machine}', HOST_MACHINE))
    const availability = await pair.forwarder.client.availability()
    assert.equal(availability.body.state, 'forward_forbidden', `availability: ${JSON.stringify(availability.body)}`)
    assert.deepEqual(await hostQueue(pair), before, "H's queue is unchanged")
    assert.equal(pair.hostBackend.accepted.length, 0, "H's backend received no job")
    const phoneQueue = await pair.forwarder.client.queue()
    assert.equal(phoneQueue.body.jobs?.length, 0, "F's own queue holds no job")
  } finally {
    await pair.stop()
  }
})
