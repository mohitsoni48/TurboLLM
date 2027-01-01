// The stall link-pair's steps (checks.md, Harness: stall link-pair; contract:dlsf-forwarded-stall): F made with a
// manual media clock (DLSF-C-109), its transfer addresses on a clock of their own that the test never moves (a
// download address lives 60 s, far less than the stall time, so on F's media clock every resume would find it
// expired; see the report), and the transfer tap holding H's answer or body as the step names. Time moves only when
// the test advances F's clock; the only real-time waits are bounded waits for bytes or for F to act on an advance.
import assert from 'node:assert/strict'
import { setImmediate as turn } from 'node:timers/promises'
import { until, withDeadline } from './forward-wait'
import { bootForwardedTransferWorld, type ForwardedTransferWorld, type Teardown } from './forwarded-transfer-world'
import { ManualClock } from './media-daemon'
import { FileReadPlan } from './transfer-tap'
import { type TransferOutcome, TransferReading } from './transfer-reading'

/** `value:dlsf.forward.stall_timeout_ms` */
export const STALL_MS = 300_000
/** How long, in real time, F may take to act on a manual-clock advance that fires its stall timer. */
const ACT_DEADLINE_MS = 5_000
/** Event-loop turns given to F after an advance that must not end a transfer, before checking it is still open. */
const SETTLE_TURNS = 50

export interface StallWorld extends ForwardedTransferWorld {
  clock: ManualClock
}

export async function bootStallWorld(t: Teardown): Promise<StallWorld> {
  const clock = new ManualClock()
  const world = await bootForwardedTransferWorld(t, { forwarderClock: clock, forwarderAddressClock: new ManualClock() })
  return { ...world, clock }
}

/** Lets F run what an advance set off (a fired timer, its abort, the response's end). */
export async function settle(): Promise<void> {
  for (let i = 0; i < SETTLE_TURNS; i++) await turn()
}

/** Waits, bounded in real time, for F to end `reading` after the advance that should have cut it. */
export function endedByForwarder(reading: TransferReading, what: string): Promise<TransferOutcome> {
  return withDeadline(reading.outcome, `F to end ${what}`, ACT_DEADLINE_MS)
}

export interface StallCut {
  plan: FileReadPlan
  outcome: TransferOutcome
}

/** The body of `address` stops after `bytes`; F must keep the response open through STALL_MS - 1 of silence and end it
 *  at STALL_MS, having carried exactly `bytes` and abandoned H's read. */
export async function stallCutAfter(w: StallWorld, address: string, bytes: number): Promise<StallCut> {
  const plan = w.tap.planNextFileRead(FileReadPlan.holdBodyAfter(bytes))
  const reading = TransferReading.start(w.pair.forwarder.origin, address)
  try {
    await reading.waitForReceived(bytes, `the first ${bytes} bytes`)
    w.clock.advance(STALL_MS - 1)
    await settle()
    assert.equal(reading.ended, false, `the transfer is still open one millisecond before ${STALL_MS} ms of silence`)
    w.clock.advance(1)
    const outcome = await endedByForwarder(reading, `the transfer after ${STALL_MS} ms with no body bytes`)
    assert.equal(outcome.bytes.length, bytes, `the cut transfer carried the ${bytes} bytes H sent and not the file's last byte`)
    await until(() => (plan.entry?.abandonedByForwarder ? true : undefined), 'H’s read to be aborted by F', ACT_DEADLINE_MS)
    return { plan, outcome }
  } finally {
    plan.release()
    reading.abort()
  }
}
