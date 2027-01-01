// flow:errs-channel-early-leave, characterisation half (checks.md, ERRS-C-015.5): a page that stays on the event
// channel receives the connected line, then its media snapshot, then later events. Passes before and after the
// error-surfacing change.
//
// Run: TURBOLLM_CORE_PATH=<core stub> npx tsx --test --test-concurrency=1 src/events/events-channel.errs.characterisation.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { textToImage } from '../media/test/test-support/media-daemon'
import { judgeChannelEnd } from '../test/test-support/errs/channel-end'
import { ChannelRig } from '../test/test-support/errs/channel-driver'

test('ERRS-C-015.5 (characterisation) a page that stays receives the connected line, then its media snapshot, then later events', async () => {
  const rig = await ChannelRig.boot(200)
  try {
    const page = await rig.open()
    await page.readUntil((m) => m.event === 'mgen.snapshot', 'the media snapshot')
    const submitted = await rig.daemon.client.submit(textToImage('errs stays'))
    assert.equal(submitted.status, 202, `the job submit answered ${submitted.status}`)
    const jobId = submitted.body.id
    await page.readUntil((m) => m.event === 'mgen.job' && m.data.includes(jobId), `the events of job ${jobId}`, 30_000)
    const order = page.messages.map((m) => (m.event === 'comment' ? m.data : m.event))
    assert.equal(order[0], 'connected', 'the connected line first')
    assert.equal(order.indexOf('mgen.snapshot'), order.findIndex((name) => name !== 'connected' && name !== 'keep-alive'), 'then the snapshot, before any event')
    assert.ok(order.indexOf('mgen.job') > order.indexOf('mgen.snapshot'), 'job events after the snapshot')
    assert.deepEqual(judgeChannelEnd(rig.timeline), [], `errs_channel_end on ${rig.timeline.join(' ')}`)
  } finally {
    await rig.stop()
  }
})
