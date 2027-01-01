// Model downloads of the default workflows, on the daemon (checks.md flow:mgwf-download-confirmation,
// flow:mgwf-no-download-without-confirmation, flow:mgwf-download-only-missing, flow:mgwf-confirm-twice,
// flow:mgwf-download-progress, flow:mgwf-pause-resume-cancel, flow:mgwf-download-checksum): nothing is requested before
// an accept, only missing files are fetched and each once, the existing Downloads list shows the same rows, pause,
// resume and cancel keep what the spec says, and a file has its final name only once verified. The Settings dialog
// halves of these criteria are the web tests'.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import type { CallResult, SubmitBody } from '../../test/test-support/contract-client'
import { until } from '../../test/test-support/forward-wait'
import {
  acceptSet,
  bytesOnDisk,
  defaultReadiness,
  diskFor,
  downloadRows,
  EDIT,
  filesUnder,
  MiB,
  modelHostFor,
  offerFor,
  openEvents,
  partOf,
  readAfterRecheck,
  rowsNamed,
  sha256Of,
  T2I,
  TEXT_TO_VIDEO_SET,
  VIDEO,
  waitForFile,
  waitForFileState,
  waitForPartBytes,
  waitForSet,
  worldFor,
} from './test-support/dl-sets'
import type { ManifestModel, Mode } from './test-support/mgwf-spec'
import type { ModelHost } from './test-support/model-host'
import type { WorkflowWorld } from './test-support/workflow-world'

const SLOW = 512 * 1024
const names = (models: readonly ManifestModel[]) => models.map((m) => m.name).sort()

function submission(mode: Mode, request: string): SubmitBody {
  return { mode, prompt: 'fox', ...(mode.endsWith('video') ? { length_s: 3 } : {}), origin: { kind: 'api', request } }
}

function assertRefusedNotReady(answer: CallResult, what: string): void {
  const failure = answer.failure as { category?: string; fields?: { code?: string }[] } | null
  assert.deepEqual(
    { status: answer.status, category: failure?.category, notReady: failure?.fields?.some((f) => f.code === 'mgwf.rule.workflow_not_ready') },
    { status: 400, category: 'invalid_input', notReady: true },
    `${what} is refused as mgwf.rule.workflow_not_ready ${JSON.stringify(answer.body)}`,
  )
}

function requestedNames(host: ModelHost): string[] {
  return [...new Set(host.requests.map((r) => r.path.slice(1)))].sort()
}

/** The modification times of present model files, to show a download left them alone. */
function mtimes(world: WorkflowWorld, models: readonly ManifestModel[]): (number | undefined)[] {
  return models.map((m) => world.install.fileFacts(m)?.mtimeMs)
}

test('MGWF-C-020.1 no request reaches the model host before the confirmation is accepted, and the first request follows the accept', async (t) => {
  const host = await modelHostFor(t)
  const w = await worldFor(t, { models: [T2I.base.name, EDIT.name] })
  assert.equal(defaultReadiness(await readAfterRecheck(w), 'text_to_video').state, 'models_missing', 'precondition: text to video misses its files')

  await offerFor(w, 'text_to_video')
  await offerFor(w, 'text_to_video')
  assert.deepEqual({ requests: host.requests.length, elsewhere: host.elsewhere }, { requests: 0, elsewhere: [] }, 'opening the confirmation twice requested nothing')

  await acceptSet(w, 'text_to_video')
  // The host is not throttled, so a file can finish before a partial file is seen; count the requests instead.
  await until(() => host.requests.length > 0 || undefined, 'the accept starts the requests')
  assert.deepEqual(requestedNames(host).filter((n) => !names(TEXT_TO_VIDEO_SET).includes(n)), [], 'only the confirmed files are requested')
})

test('MGWF-C-020.2 the offer lists each missing file with name, size and folder kind, the total, the free space, the destination <install>/models, the source host and the licence', async (t) => {
  await modelHostFor(t)
  const disk = diskFor(t)
  const w = await worldFor(t, { models: [T2I.base.name, EDIT.name] })
  disk.setFree(w.install.modelsDir, 1_073_741_824)

  const offer = await offerFor(w, 'text_to_video')
  const expected = TEXT_TO_VIDEO_SET.map((m) => ({ name: m.name, folderKind: m.folder_kind, bytes: m.bytes, source: 'models.mgwf.test', licence: m.licence }))
  assert.deepEqual(
    [...offer.files].sort((a, b) => a.name.localeCompare(b.name)),
    expected.sort((a, b) => a.name.localeCompare(b.name)),
    'each missing file once, with its manifest size, folder kind, source host and licence',
  )
  assert.deepEqual(
    { total: offer.total, free: offer.free, destination: offer.destination },
    { total: TEXT_TO_VIDEO_SET.reduce((sum, m) => sum + m.bytes, 0), free: 1_073_741_824, destination: w.install.modelsDir },
    'the total of the three sizes, the free space at the destination and the destination folder',
  )
  assert.equal(typeof offer.key, 'string', 'the confirmation carries a key')
})

test('MGWF-C-020.3 an offer that is declined or dismissed starts no download and leaves no partial file', async (t) => {
  const host = await modelHostFor(t)
  const w = await worldFor(t, { models: [EDIT.name] })
  const events = await openEvents(w)
  await offerFor(w, 'text_to_video')
  await offerFor(w, 'text_to_video')

  // Another mode's whole download runs meanwhile, so a wrongly started text to video download would have been seen.
  await acceptSet(w, 'text_to_image')
  await waitForSet(events, 'text_to_image', 'done')
  assert.deepEqual(requestedNames(host), [T2I.base.name], 'nothing of the text to video set was requested')
  assert.deepEqual(filesUnder(w.install.modelsDir), [`checkpoints/${EDIT.name}`, `checkpoints/${T2I.base.name}`].sort(), 'no text to video file or partial file')
  assert.deepEqual((await downloadRows(w)).map((r) => r.name), [T2I.base.name], 'the Downloads list has no text to video row')
})

test('MGWF-C-020.4 nothing is downloaded at install, at start or when a job is submitted, across a restart', async (t) => {
  const host = await modelHostFor(t)
  const first = await worldFor(t, { models: 'none' })
  assert.equal((await first.workflows.capabilities()).status, 200, 'the section reads its rows')
  assertRefusedNotReady(await first.client.submit(submission('text_to_image', 'before-restart')), 'the text to image submission')
  const w = await first.reboot()
  t.after(() => w.stop())
  assert.equal((await w.workflows.capabilities()).status, 200, 'the section reads its rows after the restart')
  assertRefusedNotReady(await w.client.submit(submission('text_to_video', 'after-restart')), 'the text to video submission')

  assert.deepEqual({ requests: host.requests, elsewhere: host.elsewhere }, { requests: [], elsewhere: [] }, 'no request to any model host')
  assert.deepEqual(await downloadRows(w), [], 'the Downloads list stays empty')
})

test('MGWF-C-021.1 confirming text to video with two of its three files present downloads only the third and leaves the present files alone', async (t) => {
  const host = await modelHostFor(t)
  const w = await worldFor(t, { models: [T2I.base.name, EDIT.name, VIDEO.umt5.name, VIDEO.vae.name] })
  const before = mtimes(w, [VIDEO.umt5, VIDEO.vae])
  const events = await openEvents(w)

  assert.deepEqual(await acceptSet(w, 'text_to_video'), [VIDEO.t2v.name], 'the accept starts the missing file only')
  await waitForSet(events, 'text_to_video', 'done')
  assert.deepEqual(requestedNames(host), [VIDEO.t2v.name], 'the model host was asked for the missing file only')
  assert.deepEqual(mtimes(w, [VIDEO.umt5, VIDEO.vae]), before, 'the present files keep their modification times')
})

test('MGWF-C-021.2 confirming text to video then image to video while the first still downloads fetches their shared files once', async (t) => {
  const host = await modelHostFor(t)
  for (const model of TEXT_TO_VIDEO_SET) host.throttle(model.name, SLOW)
  const w = await worldFor(t, { models: [T2I.base.name, EDIT.name] })
  const events = await openEvents(w)

  await acceptSet(w, 'text_to_video')
  const second = await acceptSet(w, 'image_to_video')
  assert.equal(existsSync(w.install.pathOf(VIDEO.t2v)), false, 'text to video was still downloading when image to video was accepted')
  assert.deepEqual(second.sort(), names([VIDEO.i2v, VIDEO.clipVision]), 'image to video adds only its own two files')
  await waitForSet(events, 'text_to_video', 'done')
  await waitForSet(events, 'image_to_video', 'done')

  for (const shared of [VIDEO.umt5, VIDEO.vae]) {
    assert.equal(host.requestsFor(shared.name).filter((r) => r.range === null).length, 1, `${shared.name} is requested from byte 0 once`)
    assert.equal((await rowsNamed(w, shared.name)).length, 1, `${shared.name} appears once in the Downloads list`)
  }
  const read = await readAfterRecheck(w)
  assert.deepEqual([defaultReadiness(read, 'text_to_video').state, defaultReadiness(read, 'image_to_video').state], ['ready', 'ready'], 'both modes read ready')
})

test('MGWF-C-021.3 accepting the same confirmation twice at once creates one download row, one partial file and one request series', async (t) => {
  const host = await modelHostFor(t)
  host.throttle(T2I.base.name, SLOW)
  const w = await worldFor(t, { models: [EDIT.name] })
  const events = await openEvents(w)
  const offer = await offerFor(w, 'text_to_image')

  const both = await Promise.all([w.workflows.downloadAccept('text_to_image', offer.key), w.workflows.downloadAccept('text_to_image', offer.key)])
  assert.deepEqual(both.map((a) => a.status < 300), [true, true], 'a repeated key is accepted and adds nothing')
  await waitForPartBytes(w, T2I.base, 1)
  assert.equal((await rowsNamed(w, T2I.base.name)).length, 1, 'one download row for the file')
  assert.deepEqual(filesUnder(w.install.modelsDir).filter((p) => p.endsWith('.part')), [`checkpoints/${T2I.base.name}.part`], 'one partial file')

  await waitForSet(events, 'text_to_image', 'done')
  assert.equal(host.requestsFor(T2I.base.name).filter((r) => r.range === null).length, 1, 'one request series from byte 0')
  assert.equal(sha256Of(w.install.pathOf(T2I.base)), T2I.base.sha256, 'the file finishes with the manifest checksum')
})

test('MGWF-C-023.2 a media model file appears in the existing Downloads list with the same received and total bytes as its latest download event', async (t) => {
  const host = await modelHostFor(t)
  host.throttleAll(SLOW)
  const w = await worldFor(t, { models: [T2I.base.name, EDIT.name], configure: (c) => void (c.downloadConcurrency = 1) })
  const events = await openEvents(w)
  await acceptSet(w, 'text_to_video')
  await waitForPartBytes(w, VIDEO.t2v, MiB)

  const paused = await w.workflows.downloadAction('text_to_video', 'pause')
  assert.ok(paused.status < 300, `pausing answered ${paused.status} ${JSON.stringify(paused.body)}`)
  await waitForFileState(events, 'text_to_video', VIDEO.t2v.name, 'paused')
  const latest = latestFile(events, VIDEO.t2v.name)
  const [row] = await rowsNamed(w, VIDEO.t2v.name)
  assert.ok(row, 'the file is a row of the Downloads list')
  assert.deepEqual({ received: row.received, total: row.total }, { received: latest.received, total: latest.total }, 'the same progress in both')
  assert.ok(latest.received > 0 && latest.total === VIDEO.t2v.bytes, `progress mid-file (${latest.received} of ${latest.total})`)
})

function latestFile(events: Awaited<ReturnType<typeof openEvents>>, name: string) {
  const files = events
    .named('mgwf.download')
    .flatMap((e) => (e.data.files as { name: string; received: number; total: number }[] | undefined) ?? [])
    .filter((f) => f.name === name)
  const last = files.at(-1)
  assert.ok(last, `a download event for ${name}`)
  return last
}

test('MGWF-C-024.1 pausing then resuming a file continues from the bytes already received, with If-Range, and finishes with the manifest checksum', async (t) => {
  const host = await modelHostFor(t)
  host.throttle(VIDEO.i2v.name, SLOW)
  const w = await worldFor(t, { models: [T2I.base.name, EDIT.name], configure: (c) => void (c.downloadConcurrency = 1) })
  const events = await openEvents(w)
  await acceptSet(w, 'image_to_video')
  await waitForPartBytes(w, VIDEO.i2v, MiB)

  assert.ok((await w.workflows.downloadAction('image_to_video', 'pause')).status < 300, 'pause is accepted')
  await waitForFileState(events, 'image_to_video', VIDEO.i2v.name, 'paused')
  const kept = bytesOnDisk(partOf(w, VIDEO.i2v))
  const requestsBefore = host.requestsFor(VIDEO.i2v.name).length
  assert.ok(kept >= MiB && kept < VIDEO.i2v.bytes, `the partial file keeps what was received (${kept})`)

  assert.ok((await w.workflows.downloadAction('image_to_video', 'resume')).status < 300, 'resume is accepted')
  await waitForFileState(events, 'image_to_video', VIDEO.i2v.name, 'verified')
  const resumed = host.requestsFor(VIDEO.i2v.name)[requestsBefore]
  assert.ok(resumed, 'a request follows the resume')
  assert.equal(resumed.range, `bytes=${kept}-`, 'the resume asks for the rest from the partial file size, not from 0')
  assert.notEqual(resumed.ifRange, null, 'guarded by If-Range')
  assert.equal(sha256Of(w.install.pathOf(VIDEO.i2v)), VIDEO.i2v.sha256, 'the file finishes with the manifest checksum')
})

test('MGWF-C-024.2 cancelling a set removes the partial files of its unfinished files, keeps its finished files and leaves the default models_missing', async (t) => {
  const host = await modelHostFor(t)
  host.throttle(VIDEO.umt5.name, SLOW)
  const w = await worldFor(t, { models: [T2I.base.name, EDIT.name], configure: (c) => void (c.downloadConcurrency = 1) })
  const events = await openEvents(w)
  await acceptSet(w, 'text_to_video')
  await waitForFileState(events, 'text_to_video', VIDEO.t2v.name, 'verified')
  await waitForPartBytes(w, VIDEO.umt5, 512 * 1024)

  assert.ok((await w.workflows.downloadAction('text_to_video', 'cancel')).status < 300, 'cancel is accepted')
  await waitForSet(events, 'text_to_video', 'cancelled')
  const requestsAtCancel = host.requests.length
  assert.deepEqual([VIDEO.umt5, VIDEO.vae].map((m) => existsSync(partOf(w, m))), [false, false], 'no partial file of an unfinished file')
  assert.equal(sha256Of(w.install.pathOf(VIDEO.t2v)), VIDEO.t2v.sha256, 'the finished file is kept')

  const readiness = defaultReadiness(await readAfterRecheck(w), 'text_to_video')
  assert.deepEqual(
    { state: readiness.state, missing: readiness.missingModels.map((m) => m.name).sort() },
    { state: 'models_missing', missing: names([VIDEO.umt5, VIDEO.vae]) },
    'the default reads models_missing listing the unfinished files',
  )
  assert.equal(host.requests.length, requestsAtCancel, 'no request follows the cancel')
})

test('MGWF-C-026.1 a served file with a wrong checksum ends failed with the checksum reason and nothing is left under its name', async (t) => {
  const host = await modelHostFor(t)
  host.serveBad(T2I.base.name)
  const w = await worldFor(t, { models: [EDIT.name] })
  const events = await openEvents(w)
  await acceptSet(w, 'text_to_image')

  const failed = await waitForFileState(events, 'text_to_image', T2I.base.name, 'failed')
  assert.equal(failed.failure, 'checksum', 'the checksum reason')
  assert.deepEqual([existsSync(w.install.pathOf(T2I.base)), existsSync(partOf(w, T2I.base))], [false, false], 'neither the file nor its partial file exists')
  assert.equal(defaultReadiness(await readAfterRecheck(w), 'text_to_image').state, 'models_missing', 'the default still reads models_missing')
})

test('MGWF-C-026.2 while a file downloads neither the folder nor ComfyUI’s listing holds its final name before it is verified', async (t) => {
  const host = await modelHostFor(t)
  host.serveBad(T2I.base.name).throttle(T2I.base.name, SLOW).throttle(EDIT.name, SLOW)
  const w = await worldFor(t, { models: 'none' })
  const events = await openEvents(w)

  await acceptSet(w, 'text_to_image')
  let ended = false
  void waitForFile(events, 'text_to_image', T2I.base.name, (f) => f.state !== 'downloading' && f.state !== 'queued', 'the bad file ends').then(() => {
    ended = true
  })
  const badSamples = await sampleUntil(w, T2I.base, () => ended)
  assert.ok(badSamples.length >= 3, `sampled the download (${badSamples.length} samples)`)
  assert.deepEqual(badSamples.filter((s) => s.inFolder || s.inListing), [], 'the unverified file never had its final name')

  // Positive control: a good file takes its name, and only as the verified file.
  await acceptSet(w, 'image_to_image')
  let verified = false
  void waitForFileState(events, 'image_to_image', EDIT.name, 'verified').then(() => {
    verified = true
  })
  const goodSamples = await sampleUntil(w, EDIT, () => verified)
  assert.deepEqual(goodSamples.filter((s) => (s.inFolder || s.inListing) && !s.complete), [], 'the name appears only with the verified content')
  assert.ok(existsSync(w.install.pathOf(EDIT)), 'the verified file has its final name')
})

interface NameSample {
  inFolder: boolean
  inListing: boolean
  complete: boolean
}

/** Samples the final name in comfy-install and in comfy-stub's listing until `done` holds. */
async function sampleUntil(w: WorkflowWorld, model: ManifestModel, done: () => boolean): Promise<NameSample[]> {
  const samples: NameSample[] = []
  while (!done()) {
    const path = w.install.pathOf(model)
    const listing = await listedCheckpoints(w)
    const inFolder = existsSync(path)
    samples.push({ inFolder, inListing: listing.includes(model.name), complete: inFolder && sha256Of(path) === model.sha256 })
  }
  return samples
}

async function listedCheckpoints(w: WorkflowWorld): Promise<string[]> {
  const res = await fetch(`${w.stub.url}/object_info`, { signal: AbortSignal.timeout(10_000) })
  const listing = (await res.json()) as Record<string, { input: { required?: Record<string, unknown[]> } }>
  return (listing.CheckpointLoaderSimple?.input.required?.ckpt_name?.[0] as string[] | undefined) ?? []
}
