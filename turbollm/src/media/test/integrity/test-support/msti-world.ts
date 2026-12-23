// One booted desktop daemon for a media-store-integrity check (checks.md: "Unless a method says otherwise"): the test
// backend, an owner subscriber on the event channel opened before the first step, the fault injector, and a chat
// whose messages every item is stored under, so the last-reference rule never removes one during a method. It also
// takes the store snapshot of checks.md (Harness) and starts a fresh daemon from a crash image.
import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import type { CallResult, ContractClient, JobSnapshot, MediaRecord, SubmitBody } from '../../test-support/contract-client'
import type { EventLog } from '../../test-support/event-log'
import { bootMediaDaemon, type MediaBootOptions, type MediaDaemon } from '../../test-support/media-daemon'
import { onlyOnce } from '../../test-support/progress-jobs'
import { type RebootedDaemon, rebootOnDataDir } from '../../test-support/progress-restart'
import { ChatFixture, type ChatMessageRef, type MediaFile } from '../../test-support/store-fixture'
import { type RenderScript, TestBackend } from '../../test-support/test-backend'
import { type StoreAttempt, type StoreCapture, type StoreCaptureAfter, judgeStore } from './store-judge'
import { StoreFaults } from './store-faults'
import { liveRecordIds, mediaRecords, storedFileIds, tempNames } from './store-probe'

const JOB_END_DEADLINE_MS = 60_000

export interface MstiWorld {
  daemon: MediaDaemon
  backend: TestBackend
  events: EventLog
  faults: StoreFaults
  fixture: ChatFixture
  chat: string
  /** A new assistant message of the world's chat, the origin of a registration or a job. */
  message(): ChatMessageRef
  /** Registers `file` under a new message of the world's chat as the owner. */
  register(file: MediaFile, details?: { requestKey?: string; prompt?: string; mode?: string }): Promise<CallResult<MediaRecord>>
  /** Submits a job from a new message of the world's chat, scripted by `script`; answers its job ID. */
  submit(script?: Partial<RenderScript>, body?: Partial<SubmitBody>): Promise<string>
  /** The job's status once its end event arrived. */
  jobEnd(jobId: string): Promise<JobSnapshot>
  /** The daemon's real stop, once, whether a step or the teardown asks first. */
  stop(): Promise<void>
}

export async function bootMstiWorld(t: TestContext, criterion: string, opts: Omit<MediaBootOptions, 'backends'> = {}): Promise<MstiWorld> {
  const backend = new TestBackend()
  const daemon = await bootMediaDaemon({ ...opts, backends: { test: backend } })
  // The injector's teardown is registered first, so a call still held is released before the daemon stops.
  const faults = StoreFaults.install(t, daemon)
  const stop = onlyOnce(() => daemon.stop())
  t.after(stop)
  const events = daemon.subscribe()
  assert.equal(await events.opened, 200, `${criterion}: the owner subscriber opened`)
  const fixture = new ChatFixture(daemon, criterion)
  const chat = await fixture.chat(`msti ${criterion}`)
  const world: MstiWorld = {
    daemon,
    backend,
    events,
    faults,
    fixture,
    chat,
    stop,
    message: () => fixture.answer(chat),
    register(file, details = {}) {
      const origin = { kind: 'chat', ...world.message() }
      return daemon.client.register(file, { origin, request_key: details.requestKey, prompt: details.prompt, mode: details.mode })
    },
    async submit(script, body = {}) {
      if (script) backend.next(script)
      const submitted = await daemon.client.submit({ mode: 'text_to_image', prompt: 'a red fox', origin: { kind: 'chat', ...world.message() }, ...body })
      assert.ok(submitted.status < 300, `${criterion}: submit answered ${submitted.status} ${JSON.stringify(submitted.body)}`)
      return submitted.body.id
    },
    async jobEnd(jobId) {
      await events.waitForEnd(jobId, JOB_END_DEADLINE_MS)
      const status = await daemon.client.status(jobId)
      assert.equal(status.status, 200, `${criterion}: the status of ${jobId} answered ${status.status}`)
      return status.body
    },
  }
  return world
}

/** What the store snapshot reads a daemon through: its data folder and its contract client. */
export interface Observed {
  dataDir: string
  client: ContractClient
}

/** The before half of the store snapshot (checks.md, Harness). */
export async function captureStore(target: Observed): Promise<StoreCapture> {
  const summary = await target.client.summary()
  assert.equal(summary.status, 200, `the storage summary answered ${summary.status}`)
  return {
    files: storedFileIds(target.dataDir),
    temp: tempNames(target.dataDir),
    records: liveRecordIds(mediaRecords(target.dataDir)),
    listed: (await target.client.listAllPages()).flat(),
    summary_count: summary.body.total.count,
  }
}

/** The after half: the before half plus the IDs a media read returns (of `candidates` and everything seen) and the IDs
 *  `media.added` named since the attempt began (`added`). */
export async function captureStoreAfter(target: Observed, added: string[], candidates: string[]): Promise<StoreCaptureAfter> {
  const capture = await captureStore(target)
  const ids = new Set([...candidates, ...capture.files, ...capture.records, ...capture.listed])
  const readable: string[] = []
  for (const id of ids) {
    const read = await target.client.mediaRead(id)
    if (read.status === 200 && read.body.deleted !== true) readable.push(id)
  }
  return { ...capture, readable, added }
}

/** IDs named by `media.added` on `events` after the first `mark` events. */
export function addedSince(events: EventLog, mark: number): string[] {
  return events.events.slice(mark).flatMap((e) => (e.event === 'media.added' ? [String(e.data.id)] : []))
}

/** Fails unless `msti_store_judge` passes the attempt, naming its violations and the capture. */
export function assertStoreJudged(attempt: StoreAttempt, what: string): void {
  const verdict = judgeStore(attempt)
  assert.deepEqual(verdict, { verdict: 'pass', violations: [] }, `${what}: msti_store_judge ${JSON.stringify(verdict.violations)} on ${JSON.stringify(attempt)}`)
}

/** A registration's answer as the judge reads it. */
export function registrationAnswer(answer: { status: number; body: { id?: unknown } } | null): 'stored' | 'refused' | 'none' {
  if (!answer) return 'none'
  return answer.status >= 200 && answer.status < 300 && typeof answer.body.id === 'string' ? 'stored' : 'refused'
}

/** A fresh daemon started on a crash image (checks.md: `daemon: {start_from: crash_image}`), stopped when `t` ends. */
export async function startFromImage(t: TestContext, image: string): Promise<RebootedDaemon & { backend: TestBackend }> {
  const backend = new TestBackend()
  const daemon = await rebootOnDataDir(image, { backends: { test: backend } })
  t.after(() => daemon.stop())
  return { ...daemon, backend }
}

/** The crash-image order of checks.md: the image is taken, the injector disarmed (releasing every hold) and the original
 *  closed without its result being read. */
export async function abandonOriginal(world: MstiWorld): Promise<void> {
  world.faults.disarm()
  await world.stop()
}
