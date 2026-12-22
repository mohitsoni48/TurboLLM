// The model-download side of the workflows harness (checks.md flow:mgwf-download-*, flow:mgwf-disk-guard,
// flow:mgwf-remove-*): one place for the world, model-host stub and small volume a download test stops in teardown,
// the `mgwf.download` event a set reports its files with, the confirmation (offer, then accept with its key), the
// files on disk and the existing Downloads list.
//
// Assumed wire shapes the plan names but does not spell out field by field (the implementer binds to these):
// - `mgwf.download` data is `{ mode, set: { state, received, total, percent }, files: [{ downloadId, name, folderKind,
//   state, received, total, bytesPerSec, failure }] }` (plan section 6, Event channel); a file's `state` is one of
//   `queued`, `downloading`, `paused`, `failed`, `verified`, `cancelled`; a set's `state` is one of `downloading`,
//   `paused`, `failed`, `done`, `cancelled`; `failure` is null or one of R1's codes `network`, `checksum`,
//   `insufficient_disk`, `source_changed`, `other` (plan section 10, R1);
// - the capabilities read's `modes[mode].models.manual` lists every workflow of the mode that reads `models_missing`
//   and whose files TurboLLM cannot place, as `{ workflowId, reason, files: [{ name, folderKind, source }] }`, where
//   `reason` is the `mgwf.manual.reason_*` key and `source` the manifest address (null for an imported workflow).
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import type { CallResult } from '../../../test/test-support/contract-client'
import type { EventLog, ReceivedEvent } from '../../../test/test-support/event-log'
import { waitUntil } from '../../../test/test-support/jobs-capture'
import { DiskSpace } from './disk-space'
import type { ManifestModel, Mode } from './mgwf-spec'
import { ModelHost } from './model-host'
import { type OfferAnswer, type Readiness, type WorkflowCapabilitiesAnswer, workflowIn } from './workflow-client'
import { bootWorkflowWorld, modelNamed, type WorkflowWorld, type WorkflowWorldOptions } from './workflow-world'

/** The longest a whole set of test model files (at most 9 MiB, throttled) may take. */
export const SET_DEADLINE_MS = 120_000
export const MiB = 1_048_576

export const T2I = {
  base: modelNamed('mgwf_base_xl.safetensors'),
}
export const VIDEO = {
  t2v: modelNamed('mgwf_t2v_1b.safetensors'),
  umt5: modelNamed('mgwf_umt5_text.safetensors'),
  vae: modelNamed('mgwf_video_vae.safetensors'),
  i2v: modelNamed('mgwf_i2v_14b.safetensors'),
  clipVision: modelNamed('mgwf_clip_vision.safetensors'),
}
export const EDIT = modelNamed('mgwf_edit_xl.safetensors')
export const LORA = modelNamed('mgwf_detail_lora.safetensors')
export const TEXT_TO_VIDEO_SET = [VIDEO.t2v, VIDEO.umt5, VIDEO.vae]
export const IMAGE_TO_VIDEO_SET = [VIDEO.i2v, VIDEO.umt5, VIDEO.vae, VIDEO.clipVision]

export interface FileProgress {
  downloadId: string
  name: string
  folderKind: string
  state: string
  received: number
  total: number
  bytesPerSec: number
  failure: string | null
}

export interface SetProgress {
  mode: Mode
  set: { state: string; received: number; total: number; percent: number }
  files: FileProgress[]
}

/** A row of the existing Downloads list (`GET /api/v1/downloads`). */
export interface DownloadRow {
  id: string
  name: string
  dest: string
  total: number
  received: number
  status: string
  error: string | null
}

export interface ManualEntry {
  workflowId: string
  reason: string
  files: { name: string; folderKind: string; source: string | null }[]
}

/** A workflow world stopped in teardown. */
export async function worldFor(t: TestContext, options: WorkflowWorldOptions = {}): Promise<WorkflowWorld> {
  const world = await bootWorkflowWorld(options)
  t.after(() => world.stop())
  return world
}

/** The model-host stub, started before the daemon so every request is recorded, stopped in teardown. */
export async function modelHostFor(t: TestContext): Promise<ModelHost> {
  const host = await new ModelHost().start()
  t.after(() => host.stop())
  return host
}

/** The small volume's free-space reading, given back in teardown. */
export function diskFor(t: TestContext): DiskSpace {
  const disk = DiskSpace.install()
  t.after(() => disk.restore())
  return disk
}

/** The daemon's chat model folder (the world's `modelDirs[0]`). */
export function chatModelDir(world: WorkflowWorld): string {
  return join(world.daemon.dataDir, 'models')
}

/** Sets the same free space for comfy-install's `models/` and the chat model folder: one volume, as the harness's. */
export function setVolumeFree(disk: DiskSpace, world: WorkflowWorld, bytes: number): void {
  disk.setFree(world.install.modelsDir, bytes)
  disk.setFree(chatModelDir(world), bytes)
}

/** Subscribes to the event channel and waits until the stream is open, so no later event is missed. */
export async function openEvents(world: WorkflowWorld): Promise<EventLog> {
  const log = world.subscribe()
  await log.opened
  return log
}

/** The confirmation's offer for a mode, failing unless it is offered. */
export async function offerFor(world: WorkflowWorld, mode: Mode): Promise<OfferAnswer> {
  const offer = await world.workflows.downloadOffer(mode)
  assert.equal(offer.status, 200, `the ${mode} download offer answered ${offer.status} ${JSON.stringify(offer.body)}`)
  return offer.body
}

/** Offers and accepts a mode's set with the offer's key; answers the names the accept started. */
export async function acceptSet(world: WorkflowWorld, mode: Mode): Promise<string[]> {
  const offer = await offerFor(world, mode)
  const accepted = await world.workflows.downloadAccept(mode, offer.key)
  assert.ok(accepted.status < 300, `accepting the ${mode} set answered ${accepted.status} ${JSON.stringify(accepted.body)}`)
  return accepted.body.started
}

/** Every `mgwf.download` event of a mode received so far. */
export function setEvents(log: EventLog, mode: Mode): SetProgress[] {
  return log.named('mgwf.download').map(asSet).filter((s) => s.mode === mode)
}

function asSet(event: ReceivedEvent): SetProgress {
  return event.data as unknown as SetProgress
}

/** The first `mgwf.download` event of `mode` whose `name` file satisfies `match`, received or still to come. */
export async function waitForFile(log: EventLog, mode: Mode, name: string, match: (file: FileProgress) => boolean, what: string): Promise<FileProgress> {
  const fileOf = (e: ReceivedEvent) => (e.event === 'mgwf.download' && asSet(e).mode === mode ? asSet(e).files.find((f) => f.name === name) : undefined)
  const event = await log.waitFor((e) => {
    const file = fileOf(e)
    return file !== undefined && match(file)
  }, what, SET_DEADLINE_MS)
  return fileOf(event) as FileProgress
}

/** Waits for a file of the set to reach `state`. */
export function waitForFileState(log: EventLog, mode: Mode, name: string, state: string): Promise<FileProgress> {
  return waitForFile(log, mode, name, (f) => f.state === state, `${name} ${state}`)
}

/** Waits for the set of `mode` to reach `state` (`done`, `cancelled`). */
export async function waitForSet(log: EventLog, mode: Mode, state: string): Promise<SetProgress> {
  const event = await log.waitFor((e) => e.event === 'mgwf.download' && asSet(e).mode === mode && asSet(e).set.state === state, `the ${mode} set ${state}`, SET_DEADLINE_MS)
  return asSet(event)
}

/** The readiness of the default of `mode` in a read. */
export function defaultReadiness(read: WorkflowCapabilitiesAnswer, mode: Mode): Readiness {
  return workflowIn(read, mode, `default.${mode}`).readiness
}

/** Waits for an `mgwf.capabilities` event in which the default of `mode` reads `state`. */
export async function waitForDefaultReadiness(log: EventLog, mode: Mode, state: Readiness['state']): Promise<WorkflowCapabilitiesAnswer> {
  const event = await log.waitFor(
    (e) => e.event === 'mgwf.capabilities' && defaultStateIn(e, mode) === state,
    `default.${mode} reads ${state}`,
    SET_DEADLINE_MS,
  )
  return event.data.capabilities as WorkflowCapabilitiesAnswer
}

function defaultStateIn(event: ReceivedEvent, mode: Mode): string | undefined {
  const read = event.data.capabilities as WorkflowCapabilitiesAnswer | undefined
  return read?.modes?.[mode]?.workflows?.find((w) => w.id === `default.${mode}`)?.readiness.state
}

/** Asks for a recheck as the owner, then reads the capabilities. */
export async function readAfterRecheck(world: WorkflowWorld): Promise<WorkflowCapabilitiesAnswer> {
  const recheck = await world.workflows.recheck()
  assert.ok(recheck.status < 300, `the recheck answered ${recheck.status} ${JSON.stringify(recheck.body)}`)
  const read = await world.workflows.capabilities()
  assert.equal(read.status, 200, `the capabilities read answered ${read.status} ${JSON.stringify(read.body)}`)
  return read.body
}

/** The manual list entries of a mode in a read (see the assumed shape above). */
export function manualEntries(read: WorkflowCapabilitiesAnswer, mode: Mode): ManualEntry[] {
  const models = read.modes[mode].models as { manual?: ManualEntry[] | null }
  return models.manual ?? []
}

/** The `.part` beside a model's destination in comfy-install. */
export function partOf(world: WorkflowWorld, model: ManifestModel): string {
  return `${world.install.pathOf(model)}.part`
}

/** The size of a file, 0 when it does not exist. */
export function bytesOnDisk(path: string): number {
  return existsSync(path) ? statSync(path).size : 0
}

/** Waits until a model's `.part` holds at least `bytes`. */
export function waitForPartBytes(world: WorkflowWorld, model: ManifestModel, bytes: number): Promise<void> {
  return waitUntil(() => bytesOnDisk(partOf(world, model)) >= bytes, `${model.name}.part reaching ${bytes} bytes`, SET_DEADLINE_MS)
}

export function sha256Of(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

/** Every file under a folder, as paths relative to it. */
export function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1))
    .sort()
}

/** The existing Downloads list, as the owner reads it. */
export async function downloadRows(world: WorkflowWorld): Promise<DownloadRow[]> {
  const answer = await world.client.call<{ downloads: DownloadRow[] }>('GET', '/downloads')
  assert.equal(answer.status, 200, `GET /api/v1/downloads answered ${answer.status}`)
  return answer.body.downloads
}

/** The rows of the Downloads list for one file name. */
export async function rowsNamed(world: WorkflowWorld, name: string): Promise<DownloadRow[]> {
  return (await downloadRows(world)).filter((row) => row.name === name)
}

/** Starts a chat model download through the existing route as the owner (`POST /api/v1/downloads`), saving a file
 *  the model-host stub serves into the chat model folder's `chat/` subfolder; answers its row ID. */
export async function startChatDownload(world: WorkflowWorld, model: ManifestModel): Promise<string> {
  const body = { url: `http://models.mgwf.test/${model.name}`, subdir: 'chat', size: model.bytes }
  const answer = await world.client.call<{ downloads: DownloadRow[] }>('POST', '/downloads', body)
  assert.equal(answer.status, 202, `the chat model download answered ${answer.status} ${JSON.stringify(answer.body)}`)
  return answer.body.downloads[0].id
}

/** Pauses, resumes or cancels a row of the existing Downloads list as the owner. */
export async function chatDownloadAction(world: WorkflowWorld, id: string, action: 'pause' | 'resume' | 'cancel'): Promise<CallResult> {
  return world.client.call('POST', `/downloads/${encodeURIComponent(id)}/${action}`)
}

/** The refusal code and params of an answer (`mgwf.download.insufficient_disk`, `{ need, free }`). */
export function refusalOf(answer: CallResult<unknown>): { status: number; code: string | undefined; params: Record<string, number> } {
  const error = (answer.body as { error?: { code?: string; params?: Record<string, number> } }).error
  return { status: answer.status, code: error?.code, params: error?.params ?? {} }
}
