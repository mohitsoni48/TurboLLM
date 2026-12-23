// One store attempt of the media-store-integrity methods, the way checks.md lays most of them out: item E stored
// before, the store snapshot `before` and a storage probe listing taken, the fault armed, the step run, the storage
// probe listing `right_after` taken at once (before any orphan sweep can run), then the methods' negative window and
// the `after` half of the snapshot, ready for msti_store_judge.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import type { MediaRecord } from '../../test-support/contract-client'
import { FIXTURE_FILES } from './msti-fixtures'
import { addedSince, assertStoreJudged, captureStore, captureStoreAfter, type MstiWorld } from './msti-world'
import type { StoreCapture, StoreCaptureAfter, StoreFault, StoreKind } from './store-judge'
import type { Fault } from './store-faults'
import { storedFileIds, tempNames } from './store-probe'

/** The methods' `wait: {seconds: 2}`: the window in which a notice that should not come would have arrived. */
export const NEGATIVE_WINDOW_MS = 2_000

export interface StorageListing {
  files: string[]
  temp: string[]
}

export interface Attempted<T> {
  result: T
  before: StoreCapture
  storageBefore: StorageListing
  rightAfter: StorageListing
  /** Event log length at arming. */
  mark: number
  /** Fault log position at arming. */
  since: number
}

/** The storage probe listing of the whole media storage, temporary folder included. */
export function storage(w: MstiWorld): StorageListing {
  return { files: storedFileIds(w.daemon.dataDir), temp: tempNames(w.daemon.dataDir) }
}

/** Item E, stored before the attempt (the methods' precondition). */
export async function storedBefore(w: MstiWorld): Promise<MediaRecord> {
  const answer = await w.register(FIXTURE_FILES.outputSecond())
  assert.equal(answer.status, 201, `item E answered ${answer.status} ${JSON.stringify(answer.body).slice(0, 200)}`)
  return answer.body
}

/** Stores E, captures `before`, arms `fault` (none when null), runs `act` and lists storage right after it. */
export async function attempt<T>(w: MstiWorld, fault: Fault | null, act: () => Promise<T>): Promise<Attempted<T>> {
  await storedBefore(w)
  const before = await captureStore(w.daemon)
  const storageBefore = storage(w)
  const mark = w.events.events.length
  const since = fault ? w.faults.arm(fault) : w.faults.log.length
  const result = await act()
  return { result, before, storageBefore, rightAfter: storage(w), mark, since }
}

/** After the negative window: the `after` half of the snapshot, with the media IDs the fault log saw since arming. */
export async function afterAttempt(w: MstiWorld, run: Attempted<unknown>, extraIds: string[] = []): Promise<{ ids: string[]; after: StoreCaptureAfter }> {
  await delay(NEGATIVE_WINDOW_MS)
  const ids = [...new Set([...w.faults.mediaIds(run.since), ...extraIds])]
  return { ids, after: await captureStoreAfter(w.daemon, addedSince(w.events, run.mark), ids) }
}

/** Fails unless msti_store_judge passes the attempt. */
export async function assertAttemptJudged(w: MstiWorld, run: Attempted<unknown>, judged: { store: StoreKind; fault: StoreFault; answer: string; what: string }, extraIds: string[] = []): Promise<StoreCaptureAfter> {
  const { ids, after } = await afterAttempt(w, run, extraIds)
  assertStoreJudged({ store: judged.store, fault: judged.fault, answer: judged.answer, attempt: ids, before: run.before, after }, judged.what)
  return after
}
