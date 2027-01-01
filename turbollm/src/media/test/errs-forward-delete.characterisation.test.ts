// flow:errs-forward-delete-flush (checks.md), characterisation: on the link-pair with its proxy as the media host
// stub, a delete made on the forwarding device F reaches H once while H can be reached, a delete made while the link
// is cut is sent once it returns, a flush that fails is logged and keeps its delete queued, and the next link-up sends
// it. Today's code already does this; the test guards that the single flush task keeps it (checks.md).
//
// Run: TURBOLLM_CORE_PATH=<core stub> npx tsx --test --test-concurrency=1 src/media/test/errs-forward-delete.characterisation.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ForwardedRepository } from '../backend/forwarding/forwarded-repository'
import { deleteOnF, deleteRequests, flushRecord, followLink, idOf, itemsOnHost, judgeFlush, queuedDeletes, within } from '../../test/test-support/errs/forward-driver'
import { assertDaemonWarnLines } from '../../test/test-support/errs/warn-lines'
import { bootLinkPair } from './test-support/forward-pair'
import { captureDaemonLog } from './test-support/jobs-capture'

const FLUSH_FAILURE = 'errs forced flush failure'

test('ERRS-C-006.1 ERRS-C-006.2 ERRS-C-006.3 ERRS-C-006.4 (characterisation) queued deletes reach the host once, survive a cut and a failed flush, and are sent on the next link-up', async () => {
  const pair = await bootLinkPair()
  const capture = captureDaemonLog()
  const queueRead = ForwardedRepository.prototype.queuedDeletes
  try {
    const heard = followLink(pair)
    const [a, b, c] = await itemsOnHost(pair, 3)
    const since = pair.proxy.requests.length
    const answeredOk = (id: string) => deleteRequests(pair, since).some((r) => idOf(r) === id && r.status === 200)

    await deleteOnF(pair, a)
    await within(() => answeredOk(a), 'ERRS-C-006.1: A deleted on the host', 30_000)

    pair.proxy.cut()
    await within(() => heard.includes('down'), 'F hears the link drop', 30_000)
    await deleteOnF(pair, b)
    assert.deepEqual(queuedDeletes(pair), [b], 'ERRS-C-006.2: B queued while cut')
    pair.proxy.restore()
    await within(() => answeredOk(b), 'ERRS-C-006.2: B deleted on the host after the link returns', 30_000)

    // The forced flush failure: the next read of the queue throws.
    ForwardedRepository.prototype.queuedDeletes = function failOnce(this: ForwardedRepository) {
      ForwardedRepository.prototype.queuedDeletes = queueRead
      throw new Error(FLUSH_FAILURE)
    }
    await deleteOnF(pair, c)
    await within(() => capture.lines.some((line) => line.includes(FLUSH_FAILURE)), 'the failed flush logged', 5000)
    ForwardedRepository.prototype.queuedDeletes = queueRead
    assert.deepEqual(queuedDeletes(pair), [c], 'ERRS-C-006.3: C still queued after the failed flush')
    assertDaemonWarnLines(capture, 'ERRS-C-006.3 the failed flush', { count: 1, names: ['[media]', FLUSH_FAILURE], forbidden: [pair.token] })

    const opened = heard.filter((h) => h === 'opened').length
    pair.proxy.cut()
    pair.proxy.restore()
    await within(() => answeredOk(c), 'ERRS-C-006.4: C sent on the next link-up', 30_000, () => `heard ${heard.join(',')}, opened before ${opened}`)

    const record = flushRecord(pair, [a, b, c], true, since)
    assert.deepEqual(judgeFlush(record), [], `errs_delete_flush_judge on ${JSON.stringify(record)}`)
    assert.equal(deleteRequests(pair, since).filter((r) => idOf(r) === a).length, 1, 'A reached the host once')
  } finally {
    ForwardedRepository.prototype.queuedDeletes = queueRead
    capture.restore()
    pair.proxy.restore()
    await pair.stop()
  }
})
