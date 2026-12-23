// flow:errs-link-state-at-start (checks.md): the forwarding device F starts while the media host stub fails every
// open of H's event stream, with a forwarded job J left running on H at F's last stop. Followers of F's link
// (Forwarding.follow) are attached before the first attempt ends: the stub holds that attempt until the follower is
// in place, then fails it. Lines come from the one shared daemon log capture.
//
// Run: TURBOLLM_CORE_PATH=<core stub> npx tsx --test --test-concurrency=1 src/media/test/errs-forward-link-state.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { followLink, heldGate, LINK_EVENTS, streamOpens, within } from '../../test/test-support/errs/forward-driver'
import { assertDaemonWarnLines } from '../../test/test-support/errs/warn-lines'
import { acceptedJobId, stageKey } from './test-support/forward-jobs'
import { bootLinkPair, chatSubmission, chatWithMessages, HOST_MACHINE } from './test-support/forward-pair'
import { withDeadline } from './test-support/forward-wait'
import { captureDaemonLog } from './test-support/jobs-capture'
import { bootWithSeam } from './test-support/media-boot-seam'

test('ERRS-C-011.1 ERRS-C-011.2 ERRS-C-011.3 ERRS-C-011.6 ERRS-C-105.1 with the host down at start, followers hear down once, one warn line names the host, a restored job is not shown reconnecting, and the host coming up adds opened (ls-001 to ls-003)', async () => {
  const pair = await bootLinkPair()
  const capture = captureDaemonLog()
  try {
    pair.hostBackend.next({ stepsPerPass: 10, holdBeforeStep: 3 })
    const chat = chatWithMessages(pair.forwarder, ['errs running job'])
    const job = acceptedJobId(await pair.forwarder.client.submit(chatSubmission('errs running job', chat.conversation, chat.messages[0])), 'J')
    await withDeadline(pair.hostBackend.waitForAccepted(1), 'H to start J')
    const stopped = pair.forwarder
    await stopped.stop()
    const restored = (await bootWithSeam(stopped.dataDir, stopped.seam).then(async (f) => {
      const shown = await f.client.status(job)
      await f.stop()
      return shown.body
    })) as Record<string, unknown>

    const first = heldGate()
    let attempts = 0
    pair.proxy.script(({ method, path }) => {
      if (method !== 'GET' || path !== LINK_EVENTS) return undefined
      attempts++
      return attempts === 1 ? { hold: first.hold, answer: { unreachable: true } } : { unreachable: true }
    })
    const since = pair.proxy.requests.length
    capture.entries.length = 0
    pair.forwarder = await bootWithSeam(stopped.dataDir, stopped.seam)
    const heard = followLink(pair)
    first.release()
    await within(() => streamOpens(pair, since).length >= 4, 'four stream open attempts', 60_000, () => `attempts ${streamOpens(pair, since).length}`)
    const whileDown = (await pair.forwarder.client.status(job)).body as unknown as Record<string, unknown>
    const heardWhileDown = [...heard]
    const lines = capture.entries.length
    pair.proxy.script(null)
    await within(() => heard.includes('opened'), 'the follower hears opened', 30_000, () => `heard ${heard.join(',')}`)

    assert.deepEqual(heardWhileDown, ['down'], 'ERRS-C-011.1 ERRS-C-011.2: down once over four failed attempts')
    assert.deepEqual(heard, ['down', 'opened'], 'ERRS-C-105.1: exactly down, then opened')
    const startLines = { entries: capture.entries.slice(0, lines), lines: capture.lines, restore: capture.restore }
    assertDaemonWarnLines(startLines as typeof capture, 'ERRS-C-011.3 the failed first open', { count: 1, names: ['[media]', HOST_MACHINE], forbidden: [pair.token] })
    assert.notEqual(stageKey({ event: 'mgen.job', data: whileDown, at: 0 }), 'reconnecting', `ERRS-C-011.6: J while the host is down: ${JSON.stringify(whileDown)}`)
    assert.equal(whileDown.state, restored.state, 'ERRS-C-011.6: J keeps the state it was restored with')
  } finally {
    capture.restore()
    pair.proxy.script(null)
    await pair.stop()
  }
})
