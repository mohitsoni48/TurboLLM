// flow:chef-forced-key-restart and flow:chef-two-daemons (CHEF-C-053.2, CHEF-C-053.3, CHEF-C-105): after a restart a
// forced send with a stored reply's request key is answered from the store and makes no job, and the registry of
// forced sends under way is each daemon's own. Both hold on the base (the stored-key lookup; the registry kept per
// Deps) and must hold after the registry moves onto ChatTurns, so they are characterisation of the change.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { holdIntake } from './test-support/intake-hold'
import { bootForcedDaemon, newChat, restartForcedDaemon, sendForcedTo, sendTo, twinDaemons } from './test-support/forced-daemons'

describe('flow:chef-forced-key-restart and flow:chef-two-daemons (characterisation)', () => {
  it('CHEF-C-053.2 after a daemon restart, a forced send with the request key of a stored reply returns that reply and makes no job', async (t) => {
    const held = await bootForcedDaemon(t)
    const conv = await newChat(held.daemon)
    const events = held.daemon.subscribe()
    const first = await sendForcedTo(held.daemon, conv, { content: '/image a fox', requestKey: 'r4' })
    await events.waitForEnd(first.jobId)
    await first.turn.finished()
    events.close()
    assert.equal(held.backend.accepted.length, 1, 'precondition: one job')

    await restartForcedDaemon(held)
    const again = sendTo(held.daemon, conv, { content: '/image a fox', requestKey: 'r4' })
    const meta = await again.waitForEvent('meta')
    await again.finished()

    assert.deepEqual(
      { reply: String(meta.data.assistantMessageId), job: again.named('part_added')[0]?.data.jobId ?? first.jobId },
      { reply: first.assistantMessageId, job: first.jobId },
      'the stored reply and its job are answered',
    )
    assert.equal(held.backend.accepted.length, 1, 'the restarted daemon made no job')
    const queue = await held.daemon.client.queue()
    assert.deepEqual(queue.body.jobs.map((j) => j.id).filter((id) => id !== first.jobId), [], 'the job list gained no job')
  })

  it('CHEF-C-053.3 two daemons in one process given the same request key each make their own reply, neither waiting on the other', async (t) => {
    const { one, two, conv } = await twinDaemons(t)
    const intakeOne = holdIntake(t, one, { held: [0] })
    const onOne = sendForcedTo(one.daemon, conv, { content: '/image a fox', requestKey: 'r5' })
    await intakeOne.call(0).made

    const onTwo = await sendForcedTo(two.daemon, conv, { content: '/image a fox', requestKey: 'r5' })

    assert.equal(two.backend.accepted.length, 1, 'the second daemon made its own job while the first one\'s send was under way')
    intakeOne.call(0).release()
    const fromOne = await onOne
    assert.equal(one.backend.accepted.length, 1, 'the first daemon made its own job')
    assert.notEqual(fromOne.jobId, onTwo.jobId)
    await Promise.all([fromOne.turn.finished(), onTwo.turn.finished()])
  })
})
