// The forwarding fixtures of error-surfacing's checks.md (Harness): the link-pair (forward-pair.ts) with its proxy as
// the media host stub (LinkProxy.script: a chosen status and body, no answer, or H's answer held until released),
// items F holds on H (registered through F, so their IDs are H's), F's queued deletes read through the forwarding
// device's own repository, a follower of F's link (Forwarding.follow), and the judge `errs_delete_flush_judge`.
import assert from 'node:assert/strict'
import type { HostObserver } from '../../../media/backend/forwarding/forwarding'
import { ForwardedRepository } from '../../../media/backend/forwarding/forwarded-repository'
import { chatWithMessages, LINK_ID, type LinkPair } from '../../../media/test/test-support/forward-pair'
import type { ProxiedRequest } from '../../../media/test/test-support/forward-proxy'
import { fixtureBytes } from '../../../media/test/test-support/vectors'

export const LINK_MEDIA = '/api/link/v1/media'
export const LINK_EVENTS = '/api/link/v1/media-generation/events'
const PNG = { bytes: fixtureBytes('input-4x4.png'), filename: 'input-4x4.png', declaredType: 'image/png' }

export function forwarding(pair: LinkPair) {
  const found = pair.forwarder.deps.media?.module.forwarding
  assert.ok(found, 'F runs the forwarding backend')
  return found
}

/** Registers `count` items through F; each lives on H under the ID F records it with. */
export async function itemsOnHost(pair: LinkPair, count: number, keyPrefix = 'errs-item'): Promise<string[]> {
  const chat = chatWithMessages(pair.forwarder, ['errs items'])
  const ids: string[] = []
  for (let n = 0; n < count; n++) {
    const answer = await pair.forwarder.client.register(PNG, { origin: { kind: 'chat', conversation: chat.conversation, message: chat.messages[0] }, request_key: `${keyPrefix}-${n}-${Date.now()}` })
    assert.equal(answer.status, 201, `registering item ${n} through F answered ${answer.status}: ${JSON.stringify(answer.body)}`)
    ids.push(answer.body.id)
  }
  return ids
}

export async function deleteOnF(pair: LinkPair, mediaId: string): Promise<void> {
  const answer = await pair.forwarder.client.deleteMedia(mediaId)
  assert.equal(answer.status, 200, `deleting ${mediaId} on F answered ${answer.status}`)
}

/** F's deletes still queued for its link, in queue order. */
export function queuedDeletes(pair: LinkPair): string[] {
  return new ForwardedRepository(pair.forwarder.deps.db.handle).queuedDeletes(LINK_ID)
}

/** The delete requests the host stub recorded, in arrival order. */
export function deleteRequests(pair: LinkPair, since = 0): ProxiedRequest[] {
  return pair.proxy.requests.slice(since).filter((r) => r.method === 'DELETE' && r.path.startsWith(`${LINK_MEDIA}/`))
}

export function idOf(request: ProxiedRequest): string {
  return decodeURIComponent(request.path.slice(LINK_MEDIA.length + 1))
}

/** Record reads of single items (not the listing, the summary, files or thumbnails), in arrival order. */
export function recordReadRequests(pair: LinkPair, since = 0): ProxiedRequest[] {
  return pair.proxy.requests
    .slice(since)
    .filter((r) => r.method === 'GET' && r.path.startsWith(`${LINK_MEDIA}/`) && !r.path.slice(LINK_MEDIA.length + 1).includes('/') && r.path !== `${LINK_MEDIA}/summary`)
}

export function recordReads(pair: LinkPair, since = 0): string[] {
  return recordReadRequests(pair, since).map(idOf)
}

export function streamOpens(pair: LinkPair, since = 0): ProxiedRequest[] {
  return pair.proxy.requests.slice(since).filter((r) => r.method === 'GET' && r.path === LINK_EVENTS)
}

/** Waits until `ok()` holds, polling every 25 ms, failing at the deadline with `what` and `detail()`. */
export async function within(ok: () => boolean, what: string, deadlineMs: number, detail: () => string = () => ''): Promise<void> {
  const started = Date.now()
  while (!ok()) {
    if (Date.now() - started > deadlineMs) assert.fail(`${what} within ${deadlineMs} ms; ${detail()}`)
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

/** Resolves once no request has reached the host stub for `quietMs` (the flush and its follow-ups have settled). */
export async function hostQuiet(pair: LinkPair, quietMs = 600, deadlineMs = 15_000): Promise<void> {
  const started = Date.now()
  let seen = pair.proxy.requests.length
  let since = Date.now()
  while (Date.now() - since < quietMs) {
    if (Date.now() - started > deadlineMs) return
    await new Promise((resolve) => setTimeout(resolve, 25))
    const pending = pair.proxy.requests.some((r) => r.endedAt === null && r.status === null && !r.dropped && r.path !== LINK_EVENTS)
    if (pair.proxy.requests.length !== seen || pending) {
      seen = pair.proxy.requests.length
      since = Date.now()
    }
  }
}

/** A release the test holds a request on. */
export function heldGate(): { hold: Promise<void>; release(): void; releasedAt: number | null } {
  let open: () => void = () => undefined
  const gate = {
    hold: new Promise<void>((resolve) => {
      open = resolve
    }),
    releasedAt: null as number | null,
    release() {
      gate.releasedAt = Date.now()
      open()
    },
  }
  return gate
}

/** What F's link followers hear: `opened` and `down`, in order. */
export function followLink(pair: LinkPair): string[] {
  const heard: string[] = []
  const follower: HostObserver = {
    hostEvent: () => undefined,
    opened: () => {
      heard.push('opened')
    },
    dropped: () => {
      heard.push('down')
    },
  }
  forwarding(pair).follow(follower)
  return heard
}

export interface FlushRecord {
  made: string[]
  requests: { id: string; start_ms: number; end_ms: number; answer: number | 'unreachable' | 'error' }[]
  queued_after: string[]
  is_complete: boolean
}

/** The host stub's record of deletes, as `errs_delete_flush_judge` reads it. */
export function flushRecord(pair: LinkPair, made: string[], isComplete: boolean, since = 0): FlushRecord {
  const requests = deleteRequests(pair, since)
  const origin = requests[0]?.at ?? 0
  return {
    made,
    requests: requests.map((r) => ({
      id: idOf(r),
      start_ms: r.at - origin,
      end_ms: (r.endedAt ?? Number.MAX_SAFE_INTEGER) - origin,
      answer: r.dropped ? 'unreachable' : (r.status ?? 'unreachable'),
    })),
    queued_after: queuedDeletes(pair),
    is_complete: isComplete,
  }
}

const NOT_FOUND = 404
const marksSent = (answer: number | string) => typeof answer === 'number' && ((answer >= 200 && answer < 300) || answer === NOT_FOUND)

/** `errs_delete_flush_judge`. */
export function judgeFlush(record: FlushRecord): string[] {
  const requests = [...record.requests].sort((a, b) => a.start_ms - b.start_ms)
  const sent = new Set(requests.filter((r) => marksSent(r.answer)).map((r) => r.id))
  const violations = new Set<string>()
  if (record.is_complete && record.made.some((id) => !sent.has(id))) violations.add('missing')
  const done = new Set<string>()
  for (const request of requests) {
    if (done.has(request.id)) violations.add('repeated')
    if (marksSent(request.answer)) done.add(request.id)
  }
  const firstRequested = [...new Set(requests.map((r) => r.id))]
  const rank = (id: string) => (record.made.includes(id) ? record.made.indexOf(id) : record.made.length)
  if (JSON.stringify(firstRequested) !== JSON.stringify([...firstRequested].sort((a, b) => rank(a) - rank(b)))) violations.add('out_of_order')
  for (let n = 1; n < requests.length; n++) if (requests[n].start_ms < requests[n - 1].end_ms) violations.add('overlap')
  if (JSON.stringify(record.queued_after) !== JSON.stringify(record.made.filter((id) => !sent.has(id)))) violations.add('queue_wrong')
  return [...violations].sort()
}
