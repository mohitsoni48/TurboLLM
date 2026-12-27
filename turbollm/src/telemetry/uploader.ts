/**
 * The telemetry uploader (ADR-299) — the half of the flywheel that never
 * existed. `bench.ts` has queued events since the MVP; nothing ever drained
 * them, which is why `TELEMETRY_UI_ENABLED` has been `false` since ADR-041.
 *
 * Offline-first is a hard constraint (ADR-009): this must never block startup,
 * never throw, and never become a failure mode of the product. Callers are not
 * expected to await it.
 *
 * There is **no credential of any kind** in the request (ADR-299 Decision 2).
 * A "public" write key would be extractable from `npm pack` and, since the
 * aggregate IS the product, that makes it a dataset-poisoning primitive. Abuse
 * is handled at the edge instead: schema allow-list, rate limits, plausibility
 * filtering, defensive analysis.
 */

import { readQueue, remove } from './queue'
import { recordSent } from './log'
import { telemetryDisabled } from './disabled'
import { REGISTRY, type EventName } from './schema'
import { telemetryFailures } from './failure-log'

/** The ingest endpoint. Public and openly documented — there is nothing secret
 *  about the URL, and pretending otherwise would be security theatre. */
export const INGEST_URL = 'https://t.turbollm.dev/v1/events'

/** Sends a batch. Returns whether it was accepted. Injected so tests never
 *  touch the network. */
export type Transport = (events: unknown[]) => Promise<boolean>

/** Consent levels that permit transmission of queued events. `unset` (undecided)
 *  is deliberately NOT among them — an undecided user has not opted in. */
function mayTransmit(level: string): boolean {
  return level === 'anon' || level === 'full'
}

/** How long the final flush of a shutdown may hold the exit back. */
const FINAL_FLUSH_CAP_MS = 1_500

/** The last flush started on each data dir's queue, while it runs or waits its turn. */
const inFlight = new Map<string, Promise<void>>()

/**
 * The last flush of a daemon that is shutting down: a {@link flush} once `after` has settled, waited for no longer
 * than `capMs` in all. Never throws. An upload unanswered at the cap is not aborted: it can still finish while the
 * rest of the teardown runs. If the process exits first, its events stay queued for the next start.
 */
export async function finalFlush(
  dataDir: string,
  currentLevel: () => string,
  { after = Promise.resolve(), transport, capMs = FINAL_FLUSH_CAP_MS }: { after?: Promise<void>; transport?: Transport; capMs?: number } = {},
): Promise<void> {
  const flushed = after.catch(() => {}).then(() => flush(dataDir, currentLevel, transport))
  let cap: ReturnType<typeof setTimeout> | undefined
  const capped = new Promise<void>((resolve) => { cap = setTimeout(resolve, capMs) })
  await Promise.race([flushed, capped])
  clearTimeout(cap)
}

/**
 * Drains the queue (see {@link drain}) once every flush already started on it has settled: an uploading flush's events
 * stay queued until the endpoint has answered, so a second one beside it would send them again. The consent level is
 * read after that wait. Never throws.
 */
export async function flush(dataDir: string, currentLevel: () => string, transport: Transport = httpTransport): Promise<void> {
  const previous = inFlight.get(dataDir) ?? Promise.resolve()
  const draining = previous.then(() => drain(dataDir, currentLevel, transport))
  inFlight.set(dataDir, draining)
  await draining
  if (inFlight.get(dataDir) === draining) inFlight.delete(dataDir)
}

/**
 * Drain the queue.
 *
 * On a failed send the events stay queued, so an offline machine loses nothing.
 * When consent is not granted the queue is **purged rather than preserved**:
 * events queued while telemetry was on must not be transmitted after the user
 * turns it off, and must not sit on disk waiting for consent to flip back on.
 */
async function drain(dataDir: string, currentLevel: () => string, transport: Transport): Promise<void> {
  try {
    const level = currentLevel()
    const queued = readQueue(dataDir)

    // The kill switch overrides stored consent entirely — found missing here in
    // pre-release review; only emit.ts/consent.ts had checked it. Treated
    // exactly like consent being off: purge rather than preserve, so nothing
    // sits on disk waiting for the flag to be removed later.
    if (telemetryDisabled() || !mayTransmit(level)) {
      for (const q of queued) remove(dataDir, q.file)
      return
    }

    // Lowering consent full → anon withdraws the full-only events already queued
    // (click stream, error fingerprints, model/harness identity): the per-event
    // requirement Emitter.canSend applies at emit time is re-applied here at send
    // time, and those events are purged rather than preserved — same reasoning as
    // consent off above.
    const sendable = level === 'full'
      ? queued
      : queued.filter((q) => {
          if (REGISTRY[q.event.event as EventName]?.consent !== 'full') return true
          remove(dataDir, q.file)
          return false
        })
    if (sendable.length === 0) return

    const events = sendable.map((q) => q.event)
    const accepted = await transport(events)
    if (accepted) {
      // Logged only on success — the submission log's value is that it records
      // what actually left the machine, not what we tried to send.
      recordSent(dataDir, events)
      for (const q of sendable) remove(dataDir, q.file)
    }
  } catch (error) {
    telemetryFailures.caught('upload', error)
    // Best-effort by contract: a telemetry failure is never the user's problem.
  }
}

/** The real transport. Short timeout — a hanging ingest must not keep a handle
 *  open or delay shutdown. A send that fails on the network (no connection, the
 *  deadline passed) is a failed upload, not an unexpected error: the queue stays
 *  for a later try and nothing is logged (CHEF-C-040). */
const httpTransport: Transport = async (events) => {
  const signal = AbortSignal.timeout(10_000)
  try {
    const res = await fetch(INGEST_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(events),
      signal,
    })
    return res.ok
  } catch (error) {
    if (isNetworkFailure(error)) return false
    throw error
  }
}

/** fetch's own failure to reach the ingest (a TypeError), or its deadline or abort. */
function isNetworkFailure(error: unknown): boolean {
  return error instanceof TypeError || (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))
}
