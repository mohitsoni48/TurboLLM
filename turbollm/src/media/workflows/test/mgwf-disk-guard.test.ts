// The disk guard before anything starts (checks.md flow:mgwf-disk-guard; MGWF-C-022 through MGWF-C-107 and the start
// guard of refactor R1): free space against the bytes still to write of this set and of every other unfinished
// download on the volume (queued, downloading, paused, failed with its partial file), times
// value:mgwf.download.disk_margin, on accept and whenever a file starts. comfy-install's `models/` and the chat model
// folder are one small volume whose free space the test sets (DiskSpace). Chat model downloads use the existing route
// with files the model-host stub serves.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  acceptSet,
  chatDownloadAction,
  diskFor,
  downloadRows,
  EDIT,
  LORA,
  MiB,
  modelHostFor,
  offerFor,
  openEvents,
  refusalOf,
  setVolumeFree,
  sha256Of,
  startChatDownload,
  T2I,
  TEXT_TO_VIDEO_SET,
  VIDEO,
  waitForFile,
  waitForFileState,
  waitForPartBytes,
  waitForSet,
  worldFor,
} from './test-support/dl-sets'
import { MGWF_VALUES } from './test-support/mgwf-spec'
import type { WorkflowWorld } from './test-support/workflow-world'

const SLOW = 256 * 1024

/** Bytes still to write times value:mgwf.download.disk_margin (1.1), in integers so 5 MiB gives exactly 5767168. */
function withMargin(bytes: number): number {
  assert.equal(MGWF_VALUES.diskMargin, 1.1)
  return (bytes * 11) / 10
}

/** Accepts a fresh offer for text to image; answers the accept. */
async function acceptTextToImage(w: WorkflowWorld) {
  const offer = await offerFor(w, 'text_to_image')
  return w.workflows.downloadAccept('text_to_image', offer.key)
}

async function cancelTextToImage(w: WorkflowWorld): Promise<void> {
  const cancelled = await w.workflows.downloadAction('text_to_image', 'cancel')
  assert.ok(cancelled.status < 300, `cancelling text to image answered ${cancelled.status}`)
}

/** Fails unless the accept was refused for space, showing `free` and the space needed (`need`, or more than free). */
function assertInsufficient(answer: Awaited<ReturnType<typeof acceptTextToImage>>, free: number, need: number | null, what: string): void {
  const refusal = refusalOf(answer)
  const shown = refusal.params.need ?? 0
  assert.deepEqual(
    { refused: refusal.status >= 400, code: refusal.code, free: refusal.params.free, need: need === null ? shown > free : Math.ceil(shown) },
    { refused: true, code: 'mgwf.download.insufficient_disk', free, need: need === null ? true : Math.ceil(need) },
    `${what}: refused with the space needed and free ${JSON.stringify(answer.body)}`,
  )
}

/** The bytes a row of the Downloads list still has to write. */
async function remainingOf(w: WorkflowWorld, id: string): Promise<number> {
  const row = (await downloadRows(w)).find((r) => r.id === id)
  assert.ok(row, `the row ${id} is listed`)
  return row.total - row.received
}

test('MGWF-C-022.1 with free space one byte short of the set times the disk margin the accept starts nothing and shows need and free; one byte more starts it', async (t) => {
  const host = await modelHostFor(t)
  host.throttle(T2I.base.name, SLOW)
  const disk = diskFor(t)
  const w = await worldFor(t, { models: [EDIT.name] })

  setVolumeFree(disk, w, 3_460_300)
  assertInsufficient(await acceptTextToImage(w), 3_460_300, withMargin(T2I.base.bytes), 'at 3460300 bytes free')
  assert.deepEqual({ requests: host.requests.length, rows: (await downloadRows(w)).length }, { requests: 0, rows: 0 }, 'nothing started')

  setVolumeFree(disk, w, 3_460_301)
  const started = await acceptTextToImage(w)
  assert.deepEqual({ status: started.status < 300, started: started.body.started }, { status: true, started: [T2I.base.name] }, 'at the margin the set starts')
  await cancelTextToImage(w)
})

test('MGWF-C-022.2 a set that fits alone but not beside a downloading chat model on the same disk is refused; with room for both it starts', async (t) => {
  const host = await modelHostFor(t)
  host.throttle(VIDEO.umt5.name, SLOW).throttle(T2I.base.name, SLOW)
  const disk = diskFor(t)
  const w = await worldFor(t, { models: [EDIT.name] })

  setVolumeFree(disk, w, 4 * MiB)
  const chat = await startChatDownload(w, VIDEO.umt5)
  assertInsufficient(await acceptTextToImage(w), 4 * MiB, null, 'beside up to 2 MiB of a downloading chat model to write')
  assert.equal(host.requestsFor(T2I.base.name).length, 0, 'the set started nothing')

  setVolumeFree(disk, w, 6 * MiB)
  const started = await acceptTextToImage(w)
  assert.ok(started.status < 300, `with 6 MiB free the set starts (${started.status} ${JSON.stringify(started.body)})`)
  await cancelTextToImage(w)
  assert.ok((await chatDownloadAction(w, chat, 'cancel')).status < 300, 'the chat model download is cancelled')
})

test('MGWF-C-022.3 a set that fits alone but not beside the remaining bytes of a paused chat model download is refused; at exactly (3 + 2 MiB) times the margin it starts', async (t) => {
  const host = await modelHostFor(t)
  host.throttle(VIDEO.umt5.name, SLOW).throttle(T2I.base.name, SLOW)
  const disk = diskFor(t)
  const w = await worldFor(t, { models: [EDIT.name] })

  setVolumeFree(disk, w, 4 * MiB)
  const chat = await startChatDownload(w, VIDEO.umt5)
  assert.ok((await chatDownloadAction(w, chat, 'pause')).status < 300, 'the chat model download is paused')
  // 5767168 when the pause came before any byte arrived (mgwf_download_plan/dp-012); less by what had arrived.
  const need = withMargin(T2I.base.bytes + (await remainingOf(w, chat)))
  assertInsufficient(await acceptTextToImage(w), 4 * MiB, need, 'beside a paused download with up to 2 MiB to write')
  setVolumeFree(disk, w, Math.ceil(need) - 1)
  assertInsufficient(await acceptTextToImage(w), Math.ceil(need) - 1, need, 'one byte under the margin on the sum')
  assert.equal(host.requestsFor(T2I.base.name).length, 0, 'the set started nothing')

  setVolumeFree(disk, w, Math.ceil(need))
  const started = await acceptTextToImage(w)
  assert.ok(started.status < 300, `at ${Math.ceil(need)} bytes free the set starts (${started.status} ${JSON.stringify(started.body)})`)
  await cancelTextToImage(w)
  assert.ok((await chatDownloadAction(w, chat, 'cancel')).status < 300, 'the chat model download is cancelled')
})

test('MGWF-C-022.4 the second file of a set does not start when free space fell below every unfinished download times the margin, although it alone would fit; Try again with room starts it', async (t) => {
  const host = await modelHostFor(t)
  host.throttle(VIDEO.t2v.name, MiB).throttle(LORA.name, SLOW)
  const disk = diskFor(t)
  const w = await worldFor(t, { models: [T2I.base.name, EDIT.name], configure: (c) => void (c.downloadConcurrency = 1) })
  setVolumeFree(disk, w, 16 * MiB)
  const chat = await startChatDownload(w, LORA)
  assert.ok((await chatDownloadAction(w, chat, 'pause')).status < 300, 'a 1 MiB chat model download is paused on the same volume')
  const events = await openEvents(w)

  await acceptSet(w, 'text_to_video')
  await waitForPartBytes(w, VIDEO.t2v, 3 * MiB)
  setVolumeFree(disk, w, 4 * MiB) // (2 + 1 MiB of the set + 1 MiB paused) x 1.1 = 4.4 MiB > 4 MiB; 2 MiB x 1.1 alone fits
  await waitForFileState(events, 'text_to_video', VIDEO.t2v.name, 'verified')
  const refused = await waitForFile(events, 'text_to_video', VIDEO.umt5.name, (f) => f.failure === 'insufficient_disk', 'the second file refused for space')
  assert.equal(refused.failure, 'insufficient_disk', 'the row shows the disk message')
  assert.equal(host.requestsFor(VIDEO.umt5.name).length, 0, 'the second file was not requested')

  setVolumeFree(disk, w, 16 * MiB)
  assert.ok((await w.workflows.downloadAction('text_to_video', 'retry')).status < 300, 'Try again is accepted')
  await waitForSet(events, 'text_to_video', 'done')
  for (const model of TEXT_TO_VIDEO_SET) assert.equal(sha256Of(w.install.pathOf(model)), model.sha256, `${model.name} finishes`)
  assert.ok((await chatDownloadAction(w, chat, 'resume')).status < 300, 'with room the paused chat model download resumes')
})
