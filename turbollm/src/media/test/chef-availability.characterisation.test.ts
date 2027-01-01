// flow:chef-availability-watch (CHEF-C-080.1, CHEF-C-080.2, CHEF-C-108): an engine started outside the daemon is
// published once to a subscriber that reads nothing, within one watch interval; with no subscriber the watch sends the
// engine nothing. Characterisation of MGEN-C-004.2 and MGWF-C-011.1. The watch runs on the media module's manual
// clock, so its interval is advanced, not waited for.
// Also flow:chef-availability-single-publish and flow:chef-availability-forwarding (CHEF-C-081.1 to CHEF-C-081.3):
// the base already publishes one event for reads made together (MediaJobs compares synchronously after each answer,
// and the status board reads through it) and a link cut once, so these pass on the base and guard the move to one
// owner. All pass on the base and after the change.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { bootLinkPair } from './test-support/forward-pair'
import { textToImage } from './test-support/media-daemon'
import { availabilityRig, availabilityStates, settle, WATCH_INTERVAL_MS } from './test-support/availability-rig'

describe('flow:chef-availability-watch (characterisation)', () => {
  it('CHEF-C-080.1 starting the engine stub while one client is subscribed and reads nothing sends one mgen.availability with state ready', async (t) => {
    const rig = await availabilityRig(t)
    const log = rig.daemon.subscribe()
    await log.waitFor((e) => e.event === 'mgen.snapshot', 'the snapshot')
    await settle()
    const from = log.events.length

    await rig.startEngine()
    rig.clock.advance(WATCH_INTERVAL_MS)
    await log.waitFor((e) => e.event === 'mgen.availability' && e.data.state === 'ready', 'ready within one watch interval')
    await settle()

    assert.deepEqual(availabilityStates(log, from), ['ready'])
    log.close()
  })

  it('CHEF-C-080.2 with no subscriber for three watch intervals, the engine stub receives no health request from the watch', async (t) => {
    const rig = await availabilityRig(t)
    const log = rig.daemon.subscribe()
    await log.waitFor((e) => e.event === 'mgen.snapshot', 'the snapshot')
    await rig.startEngine()
    rig.clock.advance(WATCH_INTERVAL_MS)
    await log.waitFor((e) => e.event === 'mgen.availability' && e.data.state === 'ready', 'the watch ran while subscribed')
    log.close()
    await settle()
    const before = rig.healthRequests()

    for (let interval = 0; interval < 3; interval++) rig.clock.advance(WATCH_INTERVAL_MS)
    await settle()

    assert.equal(rig.healthRequests() - before, 0, 'no health request reached the engine with no subscriber')
  })
})

describe('flow:chef-availability-single-publish (characterisation)', () => {
  it('CHEF-C-081.1 a status read and an availability read made together just after the engine starts produce one mgen.availability event (20 runs)', async (t) => {
    const rig = await availabilityRig(t)
    const log = rig.daemon.subscribe()
    await log.waitFor((e) => e.event === 'mgen.snapshot', 'the snapshot')
    for (let run = 0; run < 20; run++) {
      await rig.stopEngine()
      assert.notEqual(await rig.statusRead(), 'ready', `run ${run}: precondition, the engine is down`)
      await settle()
      const from = log.events.length

      await rig.startEngine()
      const [status, availability] = await Promise.all([rig.statusRead(), rig.availabilityRead()])
      rig.clock.advance(WATCH_INTERVAL_MS)
      await settle()

      assert.deepEqual([status, availability], ['ready', 'ready'], `run ${run}: both reads answer ready`)
      assert.deepEqual(availabilityStates(log, from), ['ready'], `run ${run}: one mgen.availability for the start`)
    }
    log.close()
  })

  it("CHEF-C-081.2 after an mgen.availability event, the status read's availability equals that event's state", async (t) => {
    const rig = await availabilityRig(t)
    const log = rig.daemon.subscribe()
    await log.waitFor((e) => e.event === 'mgen.snapshot', 'the snapshot')
    await settle()
    const from = log.events.length
    await rig.startEngine()
    rig.clock.advance(WATCH_INTERVAL_MS)
    const event = await log.waitFor((e) => e.event === 'mgen.availability' && log.events.indexOf(e) >= from, 'an availability event')

    assert.equal(await rig.statusRead(), String(event.data.state))
    log.close()
  })
})

describe('flow:chef-availability-forwarding (characterisation)', () => {
  it('CHEF-C-081.3 on a forwarding device, a media host going out of reach is published once as forward_unreachable, and the status read then answers it', async (t) => {
    const pair = await bootLinkPair()
    t.after(() => pair.stop())
    const forwarder = pair.forwarder
    const log = forwarder.subscribe()
    await log.waitFor((e) => e.event === 'mgen.snapshot', 'the snapshot')
    const reachable = await forwarder.client.generationStatus()
    assert.equal((reachable.body as { availability?: string }).availability, 'ready', 'precondition: the host is in reach')
    await settle()
    const from = log.events.length

    pair.proxy.cut()
    await log.waitFor((e) => e.event === 'mgen.availability' && e.data.state === 'forward_unreachable' && log.events.indexOf(e) >= from, 'forward_unreachable published', 30_000)
    const status = await forwarder.client.generationStatus()
    const refused = await forwarder.client.submit(textToImage('fox'))
    await settle()

    assert.equal((status.body as { availability?: string }).availability, 'forward_unreachable', 'the status read answers forward_unreachable')
    assert.equal(refused.failure?.category, 'forward_unreachable', 'precondition: the submit is refused')
    assert.deepEqual(availabilityStates(log, from).filter((s) => s === 'forward_unreachable'), ['forward_unreachable'], 'published once through the cut, the status read and the refused submit')
    log.close()
  })
})
