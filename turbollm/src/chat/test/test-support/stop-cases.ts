// The Stop cases of flow:chef-stop-closes-engine (CHEF-C-094, CHEF-C-117): a turn sent on the engine-kind stub, stopped
// once one of its engine requests reaches a scripted point, then read to its end. Times are on the real monotonic clock
// (performance.now()), which the daemon's Date mock does not move.
import assert from 'node:assert/strict'
import type { EngineKindDaemon, FinishedTurn, Frame } from './engine-kind-daemon'
import type { EngineReply, EngineRequest } from './engine-kind-stub'

/** Where in a turn Stop is pressed. */
export interface StopPoint {
  /** The engine request of the turn, from 0 (the round; 1 is the next round or the extra pass). */
  request: number
  /** The stub-side state that request must reach first (streamed tokens, headers sent). */
  ready: (request: EngineRequest) => boolean
  /** What the turn stream must have shown first, so the daemon has read what the stub streamed. */
  seen?: (frames: readonly Frame[]) => boolean
}

/** A turn stopped at a point, read to its end. */
export interface StoppedTurn {
  /** The stopped engine request's index among all the stub's requests. */
  index: number
  /** How many engine requests the stub had when Stop answered. */
  requestsAtStop: number
  /** When Stop answered. */
  stopAnsweredAt: number
  /** When the daemon closed the stopped request's connection; undefined when it did not within the wait. */
  closedAt: number | undefined
  /** Whether the stub ended the request itself (its script reached its end), which no Stop case allows. */
  endedByStub: boolean
  stopAnswer: boolean
  turn: FinishedTurn
}

/** A stopped turn whose request's connection the daemon closed. */
export interface StoppedRequest extends StoppedTurn {
  closedAt: number
}

/** How long a case waits for the close before it reads the turn's end; the timing rule itself is the test's. */
const CLOSE_WAIT_MS = 10_000

/** Reply text streamed as three one-token chunks, then held: `The fox jumps ` (checks.md `{text: "The fox ", hold}`). */
export function streamingText(): EngineReply[] {
  return [{ steps: [{ text: 'The ' }, { text: 'fox ' }, { text: 'jumps ' }, { hold: true }] }]
}

/** Sends a turn scripted with `replies` in a new chat (or `conv`), presses Stop once `point` is reached, waits for the
 *  daemon to close that request's connection (failing the case when it does not), and reads the turn to its end. */
export async function stopWhile(daemon: EngineKindDaemon, replies: EngineReply[], point: StopPoint, conv = daemon.conversation()): Promise<StoppedRequest> {
  const stopped = await stopAt(daemon, replies, point, conv)
  assert.ok(stopped.closedAt !== undefined, `the daemon closed engine request ${stopped.index} within ${CLOSE_WAIT_MS} ms of Stop`)
  return stopped as StoppedRequest
}

/** As `stopWhile`, but resolves whether or not the connection was closed. */
export async function stopAt(daemon: EngineKindDaemon, replies: EngineReply[], point: StopPoint, conv = daemon.conversation()): Promise<StoppedTurn> {
  const index = daemon.engine.requests.length + point.request
  daemon.engine.next(...replies)
  const running = await daemon.startSend(conv, 'tell me about foxes')
  await daemon.engine.waitUntil((requests) => requests[index] !== undefined && point.ready(requests[index]), `engine request ${index} reaching the Stop point`)
  const seen = point.seen
  if (seen) await running.waitFor(() => seen(running.frames), 'what the Stop point waits for')
  const { stopped, answeredAt } = await daemon.stop(conv)
  const requestsAtStop = daemon.engine.requests.length
  const request = daemon.engine.requests[index]
  await daemon.engine.waitUntil(() => request.closedAt !== undefined, `the daemon closing engine request ${index}`, CLOSE_WAIT_MS).catch(() => undefined)
  const endedByStub = request.finish !== ''
  daemon.engine.release()
  const turn = await running.finished
  return { index, requestsAtStop, stopAnsweredAt: answeredAt, closedAt: request.closedAt, endedByStub, stopAnswer: stopped, turn }
}

/** The turn stream's text so far for one event kind (`delta` for reply text, `reasoning`). */
export function streamedText(frames: readonly Frame[], event: 'delta' | 'reasoning'): string {
  return frames.filter((f) => f.event === event).map((f) => String(f.data.delta ?? '')).join('')
}
