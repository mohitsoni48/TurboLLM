// flow:errs-forward-delete-refused, flow:errs-forward-delete-same-millisecond, flow:errs-forward-delete-concurrent
// and flow:errs-forward-delete-stop (checks.md): the forwarding device F's queued deletes on the link-pair, with the
// pair's proxy as the media host stub (scripted delete answers per media ID, held requests). Items are registered
// through F, so their IDs are H's; the vector's names (`a`, `b`, `m-z`, ...) are mapped onto them in order. F's link
// token is the pair's own (the planted token cannot be chosen for a generated key), and is the forbidden text.
//
// Run: TURBOLLM_CORE_PATH=<core stub> npx tsx --test --test-concurrency=1 src/media/test/errs-forward-delete.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deleteOnF, deleteRequests, flushRecord, followLink, heldGate, hostQuiet, idOf, itemsOnHost, judgeFlush, LINK_MEDIA, queuedDeletes, within } from '../../test/test-support/errs/forward-driver'
import { errsCase, loadErrsVectors } from '../../test/test-support/errs/vectors'
import { assertDaemonWarnLines, warnLinesNaming } from '../../test/test-support/errs/warn-lines'
import { bootLinkPair, type LinkPair } from './test-support/forward-pair'
import { captureDaemonLog } from './test-support/jobs-capture'
import { bootWithSeam } from './test-support/media-boot-seam'
import { ManualClock } from './test-support/media-daemon'

type Step = { delete?: string; cut?: boolean; link_up?: boolean }
const QUEUE = loadErrsVectors<{ steps: Step[]; answers: Record<string, number[]> }, { requests: [string, number][]; queued_after: string[]; warns: { media_id: string; status: number }[] }>('errs_delete_queue')

const refusalBody = (status: number) => (status < 300 ? {} : { error: { category: status === 404 ? 'not_found' : 'refused', code: `errs.${status}` } })

/** Runs one errs_delete_queue case on a fresh pair: the host stub answers each scripted status in turn for its item,
 *  then H's own answer. */
async function queueCase(id: string) {
  const entry = errsCase(QUEUE, id)
  const pair = await bootLinkPair()
  const capture = captureDaemonLog()
  try {
    const heard = followLink(pair)
    const names = [...new Set(entry.input.steps.flatMap((s) => (s.delete ? [s.delete] : [])))]
    const real = await itemsOnHost(pair, names.length)
    const toReal = new Map(names.map((name, n) => [name, real[n]]))
    const toName = new Map(names.map((name, n) => [real[n], name]))
    const scripted = new Map(Object.entries(entry.input.answers).map(([name, statuses]) => [toReal.get(name) ?? name, [...statuses]]))
    pair.proxy.script(({ method, path }) => {
      if (method !== 'DELETE' || !path.startsWith(`${LINK_MEDIA}/`)) return undefined
      const status = scripted.get(decodeURIComponent(path.slice(LINK_MEDIA.length + 1)))?.shift()
      return status === undefined ? undefined : { status, body: refusalBody(status) }
    })
    const since = pair.proxy.requests.length
    for (const step of entry.input.steps) {
      if (step.delete) await deleteOnF(pair, toReal.get(step.delete) as string)
      if (step.cut) {
        pair.proxy.cut()
        await within(() => heard.includes('down'), 'F hears the cut', 30_000)
      }
      if (step.link_up) {
        const opened = heard.filter((h) => h === 'opened').length
        pair.proxy.restore()
        await within(() => heard.filter((h) => h === 'opened').length > opened, 'the follower hears opened', 30_000)
      }
      await hostQuiet(pair)
    }
    const requests = deleteRequests(pair, since).map((r) => [toName.get(idOf(r)) ?? idOf(r), r.status ?? 'unreachable'])
    const queued = queuedDeletes(pair).map((r) => toName.get(r) ?? r)
    const made = entry.input.steps.flatMap((s) => (s.delete ? [toReal.get(s.delete) as string] : []))
    const record = flushRecord(pair, made, false, since)
    return { entry, pair, capture, requests, queued, record, toReal }
  } finally {
    capture.restore()
    pair.proxy.restore()
    await pair.stop()
  }
}

function assertQueueCase(run: Awaited<ReturnType<typeof queueCase>>): void {
  const { entry } = run
  assert.deepEqual({ requests: run.requests, queued: run.queued }, { requests: entry.expect.requests, queued: entry.expect.queued_after }, `${entry.id} ${entry.note}`)
  const judged = judgeFlush(run.record)
  assert.deepEqual(judged.filter((v) => v !== 'missing'), [], `errs_delete_flush_judge on ${JSON.stringify(run.record)}`)
  for (const warn of entry.expect.warns) {
    assertDaemonWarnLines(run.capture, `${entry.id} the refusal of ${warn.media_id}`, { count: 1, names: ['[media]', run.toReal.get(warn.media_id) as string, String(warn.status)], forbidden: [run.pair.token] })
  }
  for (const [name, real] of run.toReal) {
    if (!entry.expect.warns.some((w) => w.media_id === name)) assert.deepEqual(warnLinesNaming(run.capture, ['[media]', real]), [], `${entry.id}: no warn line for ${name}`)
  }
}

const REFUSED: [string, string][] = [
  ['dq-001', 'ERRS-C-016.1 ERRS-C-016.5 a delete the host answers 500 stays queued, with one warn line naming the media ID and the status and not the link token'],
  ['dq-009', 'ERRS-C-016.1 a delete the host answers 502 stays queued like a 500'],
  ['dq-002', 'ERRS-C-016.2 a delete the host answers 403 stays queued'],
  ['dq-003', 'ERRS-C-016.3 the next delete sends the refused one again, first; answered 200 both are gone'],
  ['dq-004', 'ERRS-C-016.3 the next link-up sends the refused one again'],
  ['dq-005', 'ERRS-C-016.4 a not-found answer marks the delete sent and the next flush does not send it again'],
  ['dq-006', 'ERRS-C-016.6 a delete queued after a refused one is still sent by the same flush, in queue order'],
  ['dq-007', 'ERRS-C-016.7 deletes answered 401 and 409 stay queued with one warn line each'],
  ['dq-010', 'ERRS-C-016 control: a 204 marks the delete sent with no warn line'],
]

for (const [id, title] of REFUSED) {
  test(`${title} (vector:errs_delete_queue/${id})`, async () => {
    assertQueueCase(await queueCase(id))
  })
}

test('ERRS-C-016.3 the item a refused delete was retried for is gone from the host listing (dq-003)', async () => {
  const entry = errsCase(QUEUE, 'dq-003')
  const pair = await bootLinkPair()
  try {
    const [a, b] = await itemsOnHost(pair, 2)
    // Only the refusals are scripted; the retried delete the vector answers 200 passes through so H deletes a.
    const statuses = entry.input.answers.a.filter((status) => status >= 300)
    assert.deepEqual(statuses, [500], 'dq-003 refuses the first delete of a with 500')
    pair.proxy.script(({ method, path }) => {
      if (method !== 'DELETE' || path !== `${LINK_MEDIA}/${a}`) return undefined
      const status = statuses.shift()
      return status === undefined ? undefined : { status, body: refusalBody(status) }
    })
    await deleteOnF(pair, a)
    await hostQuiet(pair)
    assert.ok((await pair.hostAsLink.list()).body.items.some((i) => i.id === a), 'refused with 500: a is still on the host (ERRS-C-016.1)')
    await deleteOnF(pair, b)
    await hostQuiet(pair)
    const listed = (await pair.hostAsLink.list()).body.items.map((i) => i.id)
    assert.ok(!listed.includes(a) && !listed.includes(b), `a and b gone from the host listing: ${JSON.stringify(listed)}`)
    assert.deepEqual(queuedDeletes(pair), [], 'nothing queued')
  } finally {
    await pair.stop()
  }
})

test('ERRS-C-006.8 deletes made in one held clock millisecond go to the host in the order made, not media ID order (vector:errs_delete_queue/dq-008)', async () => {
  const clock = new ManualClock(Date.now())
  const pair = await bootLinkPair({ forwarderClock: clock })
  try {
    const heard = followLink(pair)
    const ids = (await itemsOnHost(pair, 3)).sort()
    // m-z, m-a, m-m of the vector: the highest ID, the lowest, then the middle one.
    const made = [ids[2], ids[0], ids[1]]
    pair.proxy.cut()
    await within(() => heard.includes('down'), 'F hears the cut', 30_000)
    const since = pair.proxy.requests.length
    for (const id of made) await deleteOnF(pair, id)
    assert.deepEqual(queuedDeletes(pair), made, 'queued while down: the order made')
    pair.proxy.restore()
    for (let n = 0; n < 10 && !heard.slice(heard.indexOf('down')).includes('opened'); n++) {
      clock.advance(15_000)
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    await within(() => deleteRequests(pair, since).filter((r) => r.status === 200).length === 3, 'the three deletes on the host', 30_000)
    assert.deepEqual(deleteRequests(pair, since).map(idOf), made, 'the host receives the deletes in the order made')
    const record = flushRecord(pair, made, true, since)
    assert.deepEqual(judgeFlush(record), [], `errs_delete_flush_judge (df-022) on ${JSON.stringify(record)}`)
  } finally {
    pair.proxy.restore()
    await pair.stop()
  }
})

/** The host stub holds every delete request 300 ms before H answers it. */
function holdEveryDelete(pair: LinkPair, ms: number): void {
  pair.proxy.script(({ method, path }) => (method === 'DELETE' && path.startsWith(`${LINK_MEDIA}/`) ? { hold: new Promise((resolve) => setTimeout(resolve, ms)) } : undefined))
}

test('ERRS-C-006.5 ERRS-C-103.1 deletes made while a flush runs are sent by that flush, once each, in order, never two at once, with no gap longer than one round trip', async () => {
  const pair = await bootLinkPair()
  try {
    const [a, b, c] = await itemsOnHost(pair, 3)
    holdEveryDelete(pair, 300)
    const since = pair.proxy.requests.length
    await deleteOnF(pair, a)
    await within(() => deleteRequests(pair, since).length === 1, 'the request for A open on the host stub', 10_000)
    await deleteOnF(pair, b)
    await deleteOnF(pair, c)
    await within(() => deleteRequests(pair, since).filter((r) => r.status === 200 && r.endedAt !== null).length === 3, 'A, B and C deleted on the host', 10_000, () => JSON.stringify(deleteRequests(pair, since)))
    const record = flushRecord(pair, [a, b, c], true, since)
    assert.deepEqual(judgeFlush(record), [], `errs_delete_flush_judge (df-002) on ${JSON.stringify(record)}`)
    const sent = deleteRequests(pair, since)
    const roundTrip = (sent[0].endedAt as number) - sent[0].at
    for (let n = 1; n < sent.length; n++) {
      const gap = sent[n].at - (sent[n - 1].endedAt as number)
      assert.ok(gap <= roundTrip, `ERRS-C-103.1: ${idOf(sent[n])} started ${gap} ms after the previous answer, more than one round trip (${roundTrip} ms)`)
    }
  } finally {
    await pair.stop()
  }
})

test('ERRS-C-006.6 ERRS-C-006.7 stopping the daemon waits for the delete under way, and the delete still queued is sent once after the restart', async () => {
  const pair = await bootLinkPair()
  const capture = captureDaemonLog()
  try {
    const [a, b] = await itemsOnHost(pair, 2)
    const gate = heldGate()
    pair.proxy.script(({ method, path }) => (method === 'DELETE' && path === `${LINK_MEDIA}/${a}` ? { hold: gate.hold } : undefined))
    const since = pair.proxy.requests.length
    await deleteOnF(pair, a)
    await deleteOnF(pair, b)
    await within(() => deleteRequests(pair, since).length === 1, 'the request for A open on the host stub', 10_000)
    const stopped = pair.forwarder
    let stoppedAt = 0
    const stopping = stopped.stop().then(() => {
      stoppedAt = Date.now()
    })
    await new Promise((resolve) => setTimeout(resolve, 500))
    gate.release()
    await stopping
    pair.proxy.script(null)
    assert.ok(stoppedAt >= (gate.releasedAt as number), `ERRS-C-006.6: the stop returned ${(gate.releasedAt as number) - stoppedAt} ms before A's request was released`)
    const firstRunRequests = deleteRequests(pair, since).length
    assert.equal(warnLinesNaming(capture, ['[media]', 'delete']).length, 0, 'the stop writes no warn line about the flush')
    pair.forwarder = await bootWithSeam(stopped.dataDir, stopped.seam)
    const firstRun = { ...flushRecord(pair, [a, b], false, since), queued_after: queuedDeletes(pair) }
    firstRun.requests = firstRun.requests.slice(0, firstRunRequests)
    assert.deepEqual(firstRun.queued_after, [b], 'ERRS-C-006.7: B still queued after the restart')
    await within(() => deleteRequests(pair, since).some((r) => idOf(r) === b && r.status === 200), 'ERRS-C-006.7: B sent after the restart', 30_000)
    await hostQuiet(pair)
    for (const id of [a, b]) assert.equal(deleteRequests(pair, since).filter((r) => idOf(r) === id && r.status === 200).length, 1, `${id === a ? 'A' : 'B'} answered ok exactly once over both runs`)
    assert.deepEqual(judgeFlush(firstRun), [], `errs_delete_flush_judge (df-011) on the first run ${JSON.stringify(firstRun)}`)
  } finally {
    capture.restore()
    await pair.stop()
  }
})
