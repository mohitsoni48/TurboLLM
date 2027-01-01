// flow:chef-retry-follow-up (CHEF-PLAN-SB-4, CHEF-C-012, CHEF-C-113): the follow-up of a part Retry is owned. When the
// part's settle write throws, when the daemon stops, or when the chat is deleted while the retried job runs, the
// process records no unhandled rejection, and a failed settle writes one daemon log line naming the part and the job.
// The base follows with `void follower.follow(...).then(settlePart).finally(...)` and no catch
// (chat-media-routes.ts), so a throwing settle is an unhandled rejection there.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { captureDaemonLog } from '../../media/test/test-support/jobs-capture'
import { ChatMediaRig } from '../media/test/test-support/chat-media-rig'
import { retriedHeld, settleTurns, unhandledRejections } from './test-support/retry-follow'

describe('flow:chef-retry-follow-up', () => {
  it("CHEF-C-012.1 with the part's settle write made to throw, the retried job's end writes one daemon log line naming the part and the job, and no unhandled rejection", async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-012.1' })
    const rejections = unhandledRejections(t)
    const { forced, retriedJobId } = await retriedHeld(rig)
    const db = rig.daemon.deps.db
    const original = db.updateMessage
    db.updateMessage = ((id: string, ...rest: unknown[]) => {
      if (id === forced.assistantMessageId) throw new Error('settle write fault')
      return (original as (...a: unknown[]) => unknown).call(db, id, ...rest)
    }) as typeof db.updateMessage
    t.after(() => {
      db.updateMessage = original
    })
    const log = captureDaemonLog()
    try {
      rig.backend.release(retriedJobId)
      await rig.ended(retriedJobId)
      await settleTurns()
    } finally {
      log.restore()
    }

    assert.deepEqual(rejections, [], 'no unhandled rejection')
    const naming = log.lines.filter((line) => line.includes(forced.partId) && line.includes(retriedJobId))
    assert.equal(naming.length, 1, `one daemon log line names the part and the job; the log was:\n${log.lines.slice(-20).join('\n')}`)
  })

  it("CHEF-C-012.2 stopping the daemon while a Retried part's job runs records no unhandled rejection, and the stop completes", async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-012.2' })
    const rejections = unhandledRejections(t)
    await retriedHeld(rig)

    const stopped = await Promise.race([rig.stop().then(() => 'stopped'), new Promise((resolve) => setTimeout(() => resolve('still stopping'), 20_000))])
    await settleTurns()

    assert.equal(stopped, 'stopped')
    assert.deepEqual(rejections, [], 'no unhandled rejection')
  })

  it("CHEF-C-012.3 deleting the chat while a Retried part's job runs, then letting the job end, records no unhandled rejection", async (t) => {
    const rig = await ChatMediaRig.boot(t, { criterion: 'CHEF-C-012.3' })
    const rejections = unhandledRejections(t)
    const { conv, retriedJobId } = await retriedHeld(rig)

    const deleted = await rig.deleteConversation(conv)
    assert.ok(deleted.status < 300, `precondition: the chat was deleted (${deleted.status})`)
    rig.backend.release(retriedJobId)
    await rig.ended(retriedJobId).catch(() => undefined)
    await settleTurns()

    assert.deepEqual(rejections, [], 'no unhandled rejection')
  })
})
