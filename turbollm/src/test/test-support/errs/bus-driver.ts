// The bus driver of checks.md (Harness): the daemon's invalidation bus with scripted subscribers that record every
// window of keys they are handed or throw on every window. The bus is built with its production default log, so its
// warn lines reach the one shared daemon log capture as the daemon's singleton's do.
import { EventBus } from '../../../events/bus'
import { captureDaemonLog, type LogCapture, waitUntil } from '../../../media/test/test-support/jobs-capture'
import { PLANTED } from './warn-lines'

export const LISTENER_FAILURE = 'errs forced listener failure'
export const FIRST_WINDOW: readonly string[] = ['conversations', `conversation:${PLANTED.key}`, 'status']
export const LATER_WINDOWS = 99

export interface BusRun {
  capture: LogCapture
  /** Every window S2 was handed, in order. */
  received: string[][]
}

/** S1 (throws), S2 (records) and, when `withThirdFailing`, S3 (throws), subscribed in that order: the first window,
 *  then 99 more of three keys each, each delivered before the next is emitted. */
export async function hundredWindows(withThirdFailing: boolean): Promise<BusRun> {
  const bus = new EventBus(1)
  const received: string[][] = []
  const capture = captureDaemonLog()
  try {
    bus.subscribe(() => {
      throw new Error(LISTENER_FAILURE)
    })
    bus.subscribe((keys) => {
      received.push([...keys])
    })
    if (withThirdFailing) {
      bus.subscribe(() => {
        throw new Error(`${LISTENER_FAILURE} (S3)`)
      })
    }
    const windows = [FIRST_WINDOW, ...Array.from({ length: LATER_WINDOWS }, (_, w) => [`downloads:${w}`, `models:${w}`, `routines:${w}`])]
    for (const [index, window] of windows.entries()) {
      for (const key of window) bus.emit(key)
      await waitUntil(() => received.length === index + 1, `window ${index + 1} to reach S2`)
    }
    return { capture, received }
  } finally {
    capture.restore()
  }
}
