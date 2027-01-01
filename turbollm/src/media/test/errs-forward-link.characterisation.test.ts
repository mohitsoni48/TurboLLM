// contract:errs-forward-registration-key and flow:errs-link-state-characterisation (checks.md), characterisation: on
// the link-pair with H real and the proxy recording the link, a registration retried with its request key answers the
// item already made and sends nothing while the link is cut; a link drop is heard by F's followers and shows the
// running job reconnecting, and on the return the queued cancel and then the queued delete reach H, in that order.
//
// Run: TURBOLLM_CORE_PATH=<core stub> npx tsx --test --test-concurrency=1 src/media/test/errs-forward-link.characterisation.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deleteOnF, deleteRequests, followLink, itemsOnHost, within } from '../../test/test-support/errs/forward-driver'
import { acceptedJobId, stageKey } from './test-support/forward-jobs'
import { bootLinkPair, chatSubmission, chatWithMessages, HOST_MACHINE } from './test-support/forward-pair'
import { withDeadline } from './test-support/forward-wait'
import { fixtureBytes } from './test-support/vectors'

const PNG = { bytes: fixtureBytes('input-4x4.png'), filename: 'input-4x4.png', declaredType: 'image/png' }
const REGISTER = '/api/link/v1/media'
const KEY = 'errs-key-1'

test('ERRS-C-009.1 ERRS-C-009.2 ERRS-C-009.3 (characterisation) a registration retried with its request key answers the first item, sends nothing while cut, and H received the key once', async () => {
  const pair = await bootLinkPair()
  try {
    const chat = chatWithMessages(pair.forwarder, ['errs register'])
    const details = { origin: { kind: 'chat', conversation: chat.conversation, message: chat.messages[0] }, request_key: KEY }
    const first = await pair.forwarder.client.register(PNG, details)
    const retry = await pair.forwarder.client.register(PNG, details)
    assert.equal(first.status, 201, JSON.stringify(first.body))
    assert.equal(retry.body.id, first.body.id, 'ERRS-C-009.1: the retry answers the first item')
    const onHost = (await pair.hostAsLink.list()).body.items.filter((item) => item.id === first.body.id)
    assert.equal(onHost.length, 1, 'ERRS-C-009.1: H holds one item for it')
    pair.proxy.cut()
    const cutAt = pair.proxy.requests.length
    const retryCut = await pair.forwarder.client.register(PNG, details)
    assert.equal(retryCut.body.id, first.body.id, 'ERRS-C-009.2: the retry while cut answers the first item')
    assert.equal(pair.proxy.requests.length, cutAt, 'ERRS-C-009.2: no request reached the proxy during the cut')
    const registers = pair.proxy.requestsTo(REGISTER, 'POST')
    assert.equal(registers.length, 1, 'one register request reached H')
    assert.equal(registers[0].requestKey, KEY, 'ERRS-C-009.3: it carries the caller key')
  } finally {
    pair.proxy.restore()
    await pair.stop()
  }
})

test('ERRS-C-011.4 ERRS-C-011.5 (characterisation) a drop is heard and shows the job reconnecting naming the host; on the return followers hear opened and the cancel then the delete reach H (ls-004 to ls-006)', async () => {
  const pair = await bootLinkPair()
  try {
    pair.hostBackend.next({ stepsPerPass: 10, holdBeforeStep: 3 }).next({ holdBeforeStep: 2 })
    const heard = followLink(pair)
    await within(() => heard.includes('opened'), 'the follower hears opened (ls-004)', 30_000)
    const [a] = await itemsOnHost(pair, 1)
    const chat = chatWithMessages(pair.forwarder, ['j', 'j2'])
    const job = acceptedJobId(await pair.forwarder.client.submit(chatSubmission('j', chat.conversation, chat.messages[0])), 'J')
    const job2 = acceptedJobId(await pair.forwarder.client.submit(chatSubmission('j2', chat.conversation, chat.messages[1])), 'J2')
    await withDeadline(pair.hostBackend.waitForAccepted(1), 'H to start J')
    const since = pair.proxy.requests.length

    pair.proxy.cut()
    await within(() => heard.includes('down'), 'the follower hears down', 30_000)
    const dropped = (await pair.forwarder.client.status(job)).body as unknown as Record<string, unknown>
    assert.equal(stageKey({ event: 'mgen.job', data: dropped, at: 0 }), 'reconnecting', `ERRS-C-011.5: J shows reconnecting: ${JSON.stringify(dropped)}`)
    assert.match(JSON.stringify(dropped), new RegExp(HOST_MACHINE), "ERRS-C-011.5: naming H's machine")
    await pair.forwarder.client.cancel(job2)
    await deleteOnF(pair, a)
    // The flush the delete starts gives up while the link is cut before the link returns.
    await new Promise((resolve) => setTimeout(resolve, 1500))
    pair.proxy.restore()
    await within(() => heard.filter((h) => h === 'opened').length === 2, 'the follower hears opened again', 60_000)
    await within(() => deleteRequests(pair, since).length > 0, 'the delete of A reaches H', 30_000)
    assert.deepEqual(heard, ['opened', 'down', 'opened'], 'ERRS-C-011.4 (ls-006): opened, down, opened')
    const cancelAt = pair.proxy.requests.slice(since).findIndex((r) => r.method === 'POST' && r.path.endsWith('/cancel'))
    const deleteAt = pair.proxy.requests.slice(since).findIndex((r) => r.method === 'DELETE')
    const seen = pair.proxy.requests.slice(since).map((r) => `${r.method} ${r.path}`).join(', ')
    assert.ok(cancelAt >= 0, `the cancel of J2 reached H; H received: [${seen}]`)
    assert.ok(cancelAt < deleteAt, `ERRS-C-011.4: the cancel reached H before the delete; H received: [${seen}]`)
  } finally {
    pair.proxy.restore()
    await pair.stop()
  }
})
