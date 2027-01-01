// Removing the model files TurboLLM downloaded, and only those (checks.md flow:mgwf-remove-models,
// flow:mgwf-remove-keeps-user-files, flow:mgwf-remove-busy, flow:mgwf-remove-not-offered; MGWF-C-031 through
// MGWF-C-111). The record of downloaded files, the size and modification time check, the shared marks, the busy check
// serialised with job acceptance and the freed sum are observed on the daemon's removal routes and on disk; the
// dialog itself is the web tests'.
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, rmSync, utimesSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import type { SubmitBody } from '../../test/test-support/contract-client'
import { acceptedJobId } from '../../test/test-support/progress-jobs'
import type { EventLog } from '../../test/test-support/event-log'
import { OTHER_MACHINE } from './test-support/dl-address'
import {
  acceptSet,
  EDIT,
  modelHostFor,
  openEvents,
  T2I,
  TEXT_TO_VIDEO_SET,
  VIDEO,
  waitForDefaultReadiness,
  waitForSet,
  worldFor,
} from './test-support/dl-sets'
import { type ManifestModel, type Mode, modelFiles } from './test-support/mgwf-spec'
import { refusalCode } from './test-support/workflow-client'
import type { WorkflowWorld } from './test-support/workflow-world'

const sum = (models: readonly ManifestModel[]) => models.reduce((total, m) => total + m.bytes, 0)

/** Downloads a mode's set through the confirmation and waits until it is done. */
async function downloaded(w: WorkflowWorld, events: EventLog, mode: Mode): Promise<void> {
  await acceptSet(w, mode)
  await waitForSet(events, mode, 'done')
}

/** A checkpoint the user copied into ComfyUI's folder themselves. */
function placeUserOwn(w: WorkflowWorld): string {
  const path = join(w.install.modelsDir, 'checkpoints', 'user_own.safetensors')
  mkdirSync(dirname(path), { recursive: true })
  copyFileSync(join(modelFiles(), EDIT.name), path)
  return path
}

/** Modification times of model files, to show nothing touched them. */
function facts(w: WorkflowWorld, models: readonly ManifestModel[]) {
  return models.map((m) => w.install.fileFacts(m))
}

/** A world with text to image and image to image ready and the text to video set downloaded by TurboLLM. */
async function textToVideoDownloaded(t: Parameters<typeof worldFor>[0], placed: string[] = []) {
  await modelHostFor(t)
  const w = await worldFor(t, { models: [T2I.base.name, EDIT.name, ...placed] })
  const events = await openEvents(w)
  await downloaded(w, events, 'text_to_video')
  return { w, events }
}

test('MGWF-C-031.1 MGWF-C-031.2 MGWF-C-031.6 the removal offer lists exactly the files TurboLLM downloaded for text to video with sizes, folder kinds, shared marks and the total, and declining deletes nothing', async (t) => {
  await modelHostFor(t)
  const w = await worldFor(t, { models: [T2I.base.name, EDIT.name] })
  const userOwn = placeUserOwn(w)
  const events = await openEvents(w)
  await downloaded(w, events, 'text_to_video')
  await downloaded(w, events, 'image_to_video')
  const before = facts(w, TEXT_TO_VIDEO_SET)

  const offer = await w.workflows.removeOffer('text_to_video')
  assert.equal(offer.status, 200, `the removal offer answered ${offer.status} ${JSON.stringify(offer.body)}`)
  assert.deepEqual(
    [...offer.body.files].map((f) => ({ name: f.name, folderKind: f.folderKind, bytes: f.bytes, sharedWith: f.sharedWith })).sort((a, b) => a.name.localeCompare(b.name)),
    [
      { name: VIDEO.t2v.name, folderKind: VIDEO.t2v.folder_kind, bytes: VIDEO.t2v.bytes, sharedWith: [] },
      { name: VIDEO.umt5.name, folderKind: VIDEO.umt5.folder_kind, bytes: VIDEO.umt5.bytes, sharedWith: ['image_to_video'] },
      { name: VIDEO.vae.name, folderKind: VIDEO.vae.folder_kind, bytes: VIDEO.vae.bytes, sharedWith: ['image_to_video'] },
    ].sort((a, b) => a.name.localeCompare(b.name)),
    'the three text to video files, the shared two marked with image to video; not the user’s file nor image to video’s own',
  )
  assert.equal(offer.body.total, sum(TEXT_TO_VIDEO_SET), 'the total to be freed')
  assert.equal((await w.workflows.removeOffer('text_to_video')).status, 200, 'a second offer (dismissed) answers too')
  assert.deepEqual(facts(w, TEXT_TO_VIDEO_SET), before, 'declining and dismissing delete nothing and touch nothing')
  assert.ok(existsSync(userOwn), 'the user’s own file is present')
})

test('MGWF-C-031.3 MGWF-C-031.6 MGWF-C-031.9 accepting the removal deletes the listed files, reports their summed size and leaves text to video and image to video models_missing', async (t) => {
  await modelHostFor(t)
  const w = await worldFor(t, { models: [T2I.base.name, EDIT.name] })
  const userOwn = placeUserOwn(w)
  const events = await openEvents(w)
  await downloaded(w, events, 'text_to_video')
  await downloaded(w, events, 'image_to_video')

  const removed = await w.workflows.removeAccept('text_to_video')
  assert.equal(removed.status, 200, `the removal answered ${removed.status} ${JSON.stringify(removed.body)}`)
  assert.deepEqual(
    [...removed.body.deleted].sort(),
    TEXT_TO_VIDEO_SET.map((m) => w.install.pathOf(m)).sort(),
    'the three listed files were deleted',
  )
  assert.equal(removed.body.freed, sum(TEXT_TO_VIDEO_SET), 'the freed size is the sum of the deleted files')
  assert.deepEqual(TEXT_TO_VIDEO_SET.map((m) => w.install.has(m)), [false, false, false], 'the files are gone from ComfyUI’s folders')
  assert.deepEqual([w.install.has(VIDEO.i2v), w.install.has(VIDEO.clipVision), existsSync(userOwn)], [true, true, true], 'other files stay')
  await waitForDefaultReadiness(events, 'text_to_video', 'models_missing')
  await waitForDefaultReadiness(events, 'image_to_video', 'models_missing')
})

test('MGWF-C-031.9 a listed file deleted by hand before the removal is accepted is not counted in the freed size', async (t) => {
  const { w } = await textToVideoDownloaded(t)
  const offer = await w.workflows.removeOffer('text_to_video')
  assert.equal(offer.status, 200, `the removal offer answered ${offer.status} ${JSON.stringify(offer.body)}`)
  rmSync(w.install.pathOf(VIDEO.vae))

  const removed = await w.workflows.removeAccept('text_to_video')
  assert.equal(removed.status, 200, `the removal answered ${removed.status} ${JSON.stringify(removed.body)}`)
  assert.deepEqual([...removed.body.deleted].sort(), [VIDEO.t2v, VIDEO.umt5].map((m) => w.install.pathOf(m)).sort(), 'only files that were there')
  assert.equal(removed.body.freed, VIDEO.t2v.bytes + VIDEO.umt5.bytes, 'the freed size excludes the file already gone')
})

test('MGWF-C-031.4 MGWF-C-031.5 a file the user placed before the download and a downloaded file the user overwrote are neither listed nor deleted', async (t) => {
  const { w } = await textToVideoDownloaded(t, [VIDEO.umt5.name])
  w.install.place(VIDEO.vae, '.v2')
  const later = Date.now() / 1000 + 60
  utimesSync(w.install.pathOf(VIDEO.vae), later, later)
  const kept = facts(w, [VIDEO.umt5, VIDEO.vae])

  const offer = await w.workflows.removeOffer('text_to_video')
  assert.equal(offer.status, 200, `the removal offer answered ${offer.status} ${JSON.stringify(offer.body)}`)
  assert.deepEqual(offer.body.files.map((f) => f.name), [VIDEO.t2v.name], 'only the file TurboLLM downloaded and nobody replaced')
  const removed = await w.workflows.removeAccept('text_to_video')
  assert.equal(removed.status, 200, `the removal answered ${removed.status} ${JSON.stringify(removed.body)}`)
  assert.deepEqual(removed.body.deleted, [w.install.pathOf(VIDEO.t2v)], 'only that file is deleted')
  assert.deepEqual(facts(w, [VIDEO.umt5, VIDEO.vae]), kept, 'the user’s files keep their content size and modification time')
  assert.ok((await w.workflows.removeOffer('text_to_video')).status >= 400, 'with nothing recorded left the removal is no longer offered')
})

function videoJob(request: string): SubmitBody {
  return { mode: 'text_to_video', prompt: 'fox', length_s: 3, origin: { kind: 'api', request } }
}

test('MGWF-C-031.7 removal while a running and a queued job use the files is refused busy and deletes nothing; after the jobs end it runs', async (t) => {
  const { w, events } = await textToVideoDownloaded(t)
  w.stub.next({ holdBeforeStep: 0 }).next({ holdBeforeStep: 0 })
  const running = acceptedJobId(await w.client.submit(videoJob('busy-running')), 'the running job')
  const queued = acceptedJobId(await w.client.submit(videoJob('busy-queued')), 'the queued job')
  const [first] = await w.stub.waitForPrompts(1)

  const busy = await w.workflows.removeAccept('text_to_video')
  assert.deepEqual({ status: busy.status, code: refusalCode(busy) }, { status: 409, code: 'mgwf.remove.busy' }, 'refused with the busy message')
  assert.deepEqual(TEXT_TO_VIDEO_SET.map((m) => w.install.has(m)), [true, true, true], 'every file is present')

  w.stub.release(first.id)
  const [, second] = await w.stub.waitForPrompts(2)
  w.stub.release(second.id)
  await events.waitForEnd(running, 60_000)
  await events.waitForEnd(queued, 60_000)
  const removed = await w.workflows.removeAccept('text_to_video')
  assert.equal(removed.status, 200, `after the jobs ended the removal runs (${removed.status} ${JSON.stringify(removed.body)})`)
})

test('MGWF-C-031.8 a mode for which TurboLLM downloaded nothing offers no removal while one it downloaded for does, and a forced removal deletes nothing', async (t) => {
  await modelHostFor(t)
  const w = await worldFor(t, { models: [T2I.base.name] })
  const events = await openEvents(w)
  await downloaded(w, events, 'image_to_image')
  assert.equal((await w.workflows.removeOffer('image_to_image')).status, 200, 'control: a mode TurboLLM downloaded for offers removal')

  assert.ok((await w.workflows.removeOffer('text_to_image')).status >= 400, 'no removal is offered for the user’s own checkpoint')
  assert.ok((await w.workflows.removeAccept('text_to_image')).status >= 400, 'a forced removal is refused')
  assert.equal(w.install.has(T2I.base), true, 'the user’s checkpoint is present')
})

test('MGWF-C-031.8 with the ComfyUI address changed to another machine the downloaded set offers no removal and nothing is deleted', async (t) => {
  const { w } = await textToVideoDownloaded(t)
  assert.equal((await w.workflows.removeOffer('text_to_video')).status, 200, 'precondition: removal is offered while ComfyUI is local')
  w.daemon.deps.store.update((c) => {
    c.comfyui.url = `http://${OTHER_MACHINE}:8188`
  })
  assert.ok((await w.workflows.removeOffer('text_to_video')).status >= 400, 'no removal is offered for a ComfyUI on another machine')
  assert.ok((await w.workflows.removeAccept('text_to_video')).status >= 400, 'a forced removal is refused')
  assert.deepEqual(TEXT_TO_VIDEO_SET.map((m) => w.install.has(m)), [true, true, true], 'every file is present')
})
