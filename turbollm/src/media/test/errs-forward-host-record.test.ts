// flow:errs-host-record-read and flow:errs-link-return-reconcile (checks.md): the forwarding device F reads the media
// host's record of a forwarded item (errs_host_record) and, when its link returns, reconciles its items with the
// host's listing (errs_reconcile_plan). The link-pair's proxy is the host stub: it answers each item's record read as
// the case gives (a deleted record is H's own record with `deleted: true`), serves the case's list pages (page 1 held
// until the test releases it), and counts record reads, list requests and delete requests. The vector's item names
// are mapped onto items registered through F, in order.
//
// Run: TURBOLLM_CORE_PATH=<core stub> npx tsx --test --test-concurrency=1 src/media/test/errs-forward-host-record.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ImmediateAnswer } from './test-support/forward-proxy'
import { deleteRequests, followLink, heldGate, hostQuiet, idOf, itemsOnHost, LINK_EVENTS, LINK_MEDIA, queuedDeletes, recordReadRequests, recordReads, within } from '../../test/test-support/errs/forward-driver'
import { errsCase, loadErrsVectors } from '../../test/test-support/errs/vectors'
import { bootLinkPair, HOST_MACHINE, type LinkPair } from './test-support/forward-pair'

type HostState = 'live' | 'deleted' | 'unreachable' | 'forbidden' | 'not_found'

/** The host stub's answer to one item record read. */
async function recordAnswer(pair: LinkPair, id: string, state: HostState): Promise<ImmediateAnswer | undefined> {
  if (state === 'live') return undefined
  if (state === 'unreachable') return { unreachable: true }
  if (state === 'forbidden') return { status: 403, body: { error: { category: 'forward_forbidden', code: 'link.forbidden' } } }
  if (state === 'not_found') return { status: 404, body: { error: { category: 'not_found', code: 'mgen.media.not_found' } } }
  const record = await pair.hostAsLink.mediaRead(id)
  assert.equal(record.status, 200, `H's record of ${id}`)
  return { status: 200, body: { ...record.body, deleted: true } }
}

function hostStateOf(host: { kind: string; status?: number; deleted?: boolean }): HostState {
  if (host.kind === 'unreachable') return 'unreachable'
  if (host.status === 403) return 'forbidden'
  if (host.status === 404) return 'not_found'
  return host.deleted ? 'deleted' : 'live'
}

const RECORD = loadErrsVectors<{ host: { kind: string; status?: number; deleted?: boolean }; operation: 'read' | 'download_address' | 'view_address' }, { answer: string; device_record: string; announced: number; queued_for_host: boolean }>('errs_host_record')

/** What F answered, as errs_host_record names it. */
function answerKind(status: number, body: Record<string, unknown>): string {
  const text = JSON.stringify(body)
  if (text.includes('host_unreachable') || text.includes('forward_unreachable')) return text.includes(HOST_MACHINE) ? 'host_unreachable' : 'host_unreachable (without the machine)'
  if (text.includes('forward_forbidden')) return 'forward_forbidden'
  if (status === 404) return 'not_found'
  if (status === 200 && typeof body.url === 'string') return 'address'
  if (status === 200 && body.deleted === true) return 'deleted_view'
  if (status === 200 && typeof body.id === 'string') return 'record'
  return `status ${status}: ${text}`
}

const RECORD_CASES: [string, string][] = [
  ['hr-001', 'ERRS-C-010.1 with the host answering the item live, F answers its record'],
  ['hr-005', 'ERRS-C-010.5 with the host unreachable, F answers host_unreachable naming the host machine and keeps the item'],
  ['hr-006', 'ERRS-C-010.5 with the host refusing the token, F answers forward_forbidden and keeps the item'],
  ['hr-007', 'ERRS-C-010.6 with the host answering not found, F answers not found, keeps the item and announces nothing'],
  ['hr-008', 'ERRS-C-010.4 control: with the host answering live, an address with purpose download is given'],
  ['hr-009', 'ERRS-C-010.5 with the host unreachable, an address with purpose download names the host'],
  ['hr-010', 'ERRS-C-010.4 control: with the host answering live, an address with purpose view is given'],
  ['hr-002', 'ERRS-C-010.2 ERRS-C-010.3 with the host answering deleted, F answers the deleted view, the item leaves its list, one media.deleted is announced and nothing is queued for the host'],
  ['hr-003', 'ERRS-C-010.4 with the host answering deleted, an address with purpose download answers not found'],
  ['hr-004', 'ERRS-C-010.4 with the host answering deleted, an address with purpose view answers not found'],
]

for (const [id, title] of RECORD_CASES) {
  test(`${title} (vector:errs_host_record/${id})`, async () => {
    const entry = errsCase(RECORD, id)
    const pair = await bootLinkPair()
    try {
      const [x] = await itemsOnHost(pair, 1)
      const notices = pair.forwarder.subscribe()
      const answer = await recordAnswer(pair, x, hostStateOf(entry.input.host))
      pair.proxy.script(({ method, path }) => (method === 'GET' && path === `${LINK_MEDIA}/${x}` ? answer : undefined))
      const since = pair.proxy.requests.length
      const got =
        entry.input.operation === 'read'
          ? await pair.forwarder.client.mediaRead(x)
          : await pair.forwarder.client.call('POST', `/media/${x}/address`, { purpose: entry.input.operation === 'download_address' ? 'download' : 'view' })
      await hostQuiet(pair)
      const listed = (await pair.forwarder.client.list()).body.items.map((item) => item.id)
      const observed = {
        answer: answerKind(got.status, got.body as unknown as Record<string, unknown>),
        device_record: listed.includes(x) ? 'live' : 'deleted',
        announced: notices.events.filter((e) => e.event === 'media.deleted' && e.data.id === x).length,
        queued_for_host: queuedDeletes(pair).includes(x) || deleteRequests(pair, since).some((r) => idOf(r) === x),
      }
      notices.close()
      assert.deepEqual(observed, { answer: entry.expect.answer, device_record: entry.expect.device_record, announced: entry.expect.announced, queued_for_host: entry.expect.queued_for_host }, `${id} ${entry.note}`)
    } finally {
      await pair.stop()
    }
  })
}

interface ReconcileInput {
  device_items: { id: string; link: string; recorded_ms: number }[]
  listing_began_ms: number
  pages: string[][]
  pages_read: number
  host_records: Record<string, HostState>
}
const PLAN = loadErrsVectors<ReconcileInput, { record_reads: string[]; deleted: string[]; announced: string[]; sent_to_host: string[] }>('errs_reconcile_plan')
const OTHER_LINK = 'errs-link-l2'
const PAGE_CURSOR = 'errs-page-'

async function reconcileCase(id: string) {
  const entry = errsCase(PLAN, id)
  const pair = await bootLinkPair()
  try {
    const heard = followLink(pair)
    const before = entry.input.device_items.filter((item) => item.recorded_ms < entry.input.listing_began_ms)
    const late = entry.input.device_items.filter((item) => item.recorded_ms >= entry.input.listing_began_ms)
    const real = await itemsOnHost(pair, before.length)
    const toReal = new Map(before.map((item, n) => [item.id, real[n]]))
    // Items of another link: recorded on F as living on that link's host (the second link fixture of checks.md).
    for (const item of before.filter((i) => i.link !== 'L1')) {
      pair.forwarder.deps.db.handle.prepare('UPDATE forwarded_media SET link_id = ? WHERE media_id = ?').run(OTHER_LINK, toReal.get(item.id) as string)
    }
    const records = new Map<string, unknown>()
    for (const [, realId] of toReal) records.set(realId, (await pair.hostAsLink.mediaRead(realId)).body)
    const recordAnswers = new Map<string, ImmediateAnswer | undefined>()
    for (const [name, state] of Object.entries(entry.input.host_records)) {
      const realId = toReal.get(name)
      if (realId) recordAnswers.set(realId, await recordAnswer(pair, realId, state))
    }

    pair.proxy.cut()
    await within(() => heard.includes('down'), 'F hears the cut', 30_000)
    const page1 = heldGate()
    const pageRequests: { page: number; at: number }[] = []
    pair.proxy.script(({ method, path, query }) => {
      if (method === 'GET' && path === LINK_MEDIA) {
        const cursor = query.get('cursor')
        const page = cursor?.startsWith(PAGE_CURSOR) ? Number(cursor.slice(PAGE_CURSOR.length)) : 0
        pageRequests.push({ page, at: Date.now() })
        if (page >= entry.input.pages_read) return page === 0 ? { hold: page1.hold, answer: { unreachable: true } } : { unreachable: true }
        const items = (entry.input.pages[page] ?? []).map((name) => records.get(toReal.get(name) ?? '')).filter(Boolean)
        const body = { items, next_cursor: page + 1 < entry.input.pages.length ? `${PAGE_CURSOR}${page + 1}` : null }
        return page === 0 ? { hold: page1.hold, answer: { status: 200, body } } : { status: 200, body }
      }
      if (method === 'GET' && path.startsWith(`${LINK_MEDIA}/`)) {
        const realId = decodeURIComponent(path.slice(LINK_MEDIA.length + 1))
        return recordAnswers.has(realId) ? recordAnswers.get(realId) : undefined
      }
      return undefined
    })
    const notices = pair.forwarder.subscribe()
    const since = pair.proxy.requests.length
    pair.proxy.restore()
    await within(() => pageRequests.some((r) => r.page === 0), 'the link return to request page 1 of the listing', 15_000, () => `heard ${heard.join(',')}`)
    for (const [n, item] of late.entries()) toReal.set(item.id, (await itemsOnHost(pair, 1, `errs-late-${n}`))[0])
    // Record reads are counted from the release of page 1: a registration's own follow-up reads (the NSFW verdict
    // follower reads a new item's record) are not the reconciliation's, so they are let finish first.
    await requestsSettled(pair)
    const readsFrom = pair.proxy.requests.length
    page1.release()
    await hostQuiet(pair, 1000, 30_000)
    const toName = new Map([...toReal].map(([name, realId]) => [realId, name]))
    const listed = new Set((await pair.forwarder.client.list()).body.items.map((item) => item.id))
    const reads = recordReads(pair, readsFrom).map((realId) => toName.get(realId) ?? realId)
    const observed = {
      record_reads: [...reads].sort(),
      deleted: [...toReal].filter(([, realId]) => !listed.has(realId)).map(([name]) => name).sort(),
      announced: notices.events.filter((e) => e.event === 'media.deleted').map((e) => toName.get(String(e.data.id)) ?? String(e.data.id)).sort(),
      sent_to_host: deleteRequests(pair, since).map((r) => toName.get(idOf(r)) ?? idOf(r)),
    }
    notices.close()
    const [firstRead] = recordReadRequests(pair, readsFrom)
    return { entry, observed, reads, pageRequests, firstReadAt: firstRead?.at ?? null }
  } finally {
    pair.proxy.restore()
    await pair.stop()
  }
}

/** Waits until F has made no new host request for 500 ms and none is pending but the list requests held on page 1. */
async function requestsSettled(pair: LinkPair): Promise<void> {
  let seen = -1
  let quietSince = Date.now()
  const deadline = Date.now() + 15_000
  while (Date.now() - quietSince < 500) {
    assert.ok(Date.now() < deadline, 'the late registrations\' own host requests settle')
    await new Promise((resolve) => setTimeout(resolve, 25))
    const pending = pair.proxy.requests.filter((r) => r.endedAt === null && r.status === null && !r.dropped && r.path !== LINK_EVENTS)
    const onlyHeldLists = pending.every((r) => r.method === 'GET' && r.path === LINK_MEDIA)
    if (pair.proxy.requests.length !== seen || !onlyHeldLists) {
      seen = pair.proxy.requests.length
      quietSince = Date.now()
    }
  }
}

const RECONCILE_CASES: [string, string][] = [
  ['rc-001', 'ERRS-C-010.7 an item deleted on the host while the link was down is read once, answers deleted, and is deleted on F and announced once'],
  ['rc-008', 'ERRS-C-010.7 ERRS-C-010.13 a complete empty list reads every earlier item once and deletes those answering deleted'],
  ['rc-002', 'ERRS-C-010.8 items the host still lists stay on F'],
  ['rc-006', 'ERRS-C-010.8 an item of another link is not touched'],
  ['rc-003', 'ERRS-C-010.9 the host going away after the first of two pages deletes nothing'],
  ['rc-007', 'ERRS-C-010.9 the host unreachable at the first page deletes nothing'],
  ['rc-005', 'ERRS-C-010.10 an item registered after the listing began is kept'],
  ['rc-004', 'ERRS-C-104.1 a list over three pages is read to its end before any record read or delete; only the item named on none is deleted'],
  ['rc-009', 'ERRS-C-010.11 an unlisted item whose record read answers live stays on F, unannounced'],
  ['rc-010', 'ERRS-C-010.12 unlisted items answering unreachable, forbidden and not found all stay on F'],
  ['rc-011', 'ERRS-C-010.13 ERRS-C-104.1 over two pages only the two unlisted items are read, once each, and only the deleted one goes'],
  ['rc-012', 'ERRS-C-010.13 with every item listed no record is read'],
  ['rc-013', 'ERRS-C-010.9 ERRS-C-010.13 a list cut before its end reads no record'],
  ['rc-014', 'ERRS-C-010.10 ERRS-C-010.13 an item registered after the listing began is neither read nor deleted'],
]

for (const [id, title] of RECONCILE_CASES) {
  test(`${title} (vector:errs_reconcile_plan/${id})`, async () => {
    const run = await reconcileCase(id)
    const expect = run.entry.expect
    assert.deepEqual(run.observed, { record_reads: [...expect.record_reads].sort(), deleted: [...expect.deleted].sort(), announced: [...expect.announced].sort(), sent_to_host: expect.sent_to_host }, `${id} ${run.entry.note}`)
    assert.equal(run.reads.length, new Set(run.reads).size, 'each item read at most once')
    if (run.entry.input.pages_read === run.entry.input.pages.length && run.firstReadAt !== null) {
      const lastPage = Math.max(...run.pageRequests.filter((r) => r.page === run.entry.input.pages.length - 1).map((r) => r.at))
      assert.ok(lastPage <= run.firstReadAt, 'ERRS-C-104.1: the last page was requested before the first record read')
    }
  })
}
