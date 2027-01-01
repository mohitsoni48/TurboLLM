// The download manager's disk rule and final rename as media-generation/workflows needs them for every row, chat
// models included (refactor R1 of docs/dexter/media-generation-workflows-web-typescript-plan.md, MGWF-C-022,
// MGWF-C-107), and the owner's answers to the plan's suspected bugs: SB-9 / SF-30 (a free space that cannot be read
// refuses the download), SB-10 (paused and errored rows with a partial file count, and the margin applies to the sum
// of every unfinished download on the volume) and SB-12 (a finished download never replaces a file of the same name
// that appeared meanwhile). Free space is set through DiskSpace; requests go to a fetch double through the manager's
// test seam, so nothing leaves the machine.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { DiskSpace } from '../media/workflows/test/test-support/disk-space'
import { waitUntil } from '../media/test/test-support/jobs-capture'
import { tmpDir } from '../test-support/tmp'
import { DownloadError, DownloadManager, type DownloadRecord, setDownloadGetForTests } from './downloads'
import type { DownloadGet } from './http-get'
import { httpGet } from './http-get'

const MB = 1_000_000

interface Setup {
  manager: DownloadManager
  modelDir: string
  disk: DiskSpace
  /** Answers the manager's next requests with `get` from now on. */
  respondWith(get: DownloadGet): void
}

/** A manager on a fresh model folder whose volume reports `free` bytes; requests hang until `respondWith`. */
function managerWithFree(t: TestContext, free: number, downloadConcurrency?: number): Setup {
  const root = tmpDir('tllm-dl-disk-rule-')
  const modelDir = join(root, 'models')
  const stateDir = join(root, 'state')
  mkdirSync(modelDir, { recursive: true })
  mkdirSync(stateDir, { recursive: true })
  const disk = DiskSpace.install().setFree(modelDir, free)
  const responder = { get: hangUntilAborted as DownloadGet }
  setDownloadGetForTests((url, init) => responder.get(url, init))
  t.after(() => {
    disk.restore()
    setDownloadGetForTests(httpGet)
  })
  const config = { primaryModelDir: modelDir, modelDirs: [modelDir], downloadConcurrency }
  const store = { dir: () => stateDir, snapshot: () => config, read: () => config } as unknown as ConstructorParameters<typeof DownloadManager>[0]
  const manager = new DownloadManager(store, () => {}, () => ({}))
  return { manager, modelDir, disk, respondWith: (get) => void (responder.get = get) }
}

/** A request that never answers, and ends as a real one does when its download is paused or cancelled. */
function hangUntilAborted(_url: string, init: { signal: AbortSignal }): Promise<Response> {
  return new Promise<Response>((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
  })
}

function file(manager: DownloadManager, name: string, size: number): Promise<DownloadRecord[]> {
  return manager.enqueue({ repo: 'owner/models', rfilename: name, size, subdir: name.replace(/\W/g, '-') })
}

async function rejectsForDisk(attempt: Promise<unknown>, what: string): Promise<void> {
  await assert.rejects(attempt, (e: unknown) => e instanceof DownloadError && e.code === 'insufficient_disk', `${what} is refused for disk space`)
}

/** Pauses a row and waits until its request has ended, so its run no longer holds the row. */
async function paused(manager: DownloadManager, rec: DownloadRecord): Promise<void> {
  assert.equal(manager.pause(rec.id), true, `${rec.name} pauses`)
  await waitUntil(() => manager.activeCount() === 0, `${rec.name}'s request ending`)
}

test('SB-9 SF-30 MGWF-C-022 a volume whose free space cannot be read refuses the download and creates no row', async (t) => {
  const { manager, modelDir, disk } = managerWithFree(t, 10 * MB)
  disk.setUnreadable(modelDir)
  await rejectsForDisk(file(manager, 'a.safetensors', 1000), 'a 1000-byte file on an unreadable volume')
  assert.deepEqual(manager.list(), [], 'no row was created')
})

test('SB-10 MGWF-C-022.3 a paused row with 4.5 MB still to write counts: a new 5 MB file at 10 MB free is refused, (4.5 + 5) x 1.1 > 10', async (t) => {
  const { manager } = managerWithFree(t, 10 * MB)
  const [first] = await file(manager, 'paused.safetensors', 4.5 * MB)
  await paused(manager, first)
  await rejectsForDisk(file(manager, 'new.safetensors', 5 * MB), 'the 5 MB file beside the paused row')
  assert.deepEqual(manager.list().map((r) => r.name), ['paused.safetensors'], 'only the paused row exists')
})

test('SB-10 MGWF-C-022 the margin applies to the sum: a queued 4.5 MB row and a new 4.6 MB file at 10 MB free are refused, (4.5 + 4.6) x 1.1 > 10', async (t) => {
  const { manager } = managerWithFree(t, 10 * MB, 1)
  await file(manager, 'running.safetensors', 1) // holds the one download slot
  const [queued] = await file(manager, 'queued.safetensors', 4.5 * MB)
  assert.equal(queued.status, 'queued', 'precondition: the 4.5 MB row waits in the queue')
  await rejectsForDisk(file(manager, 'new.safetensors', 4.6 * MB), 'the 4.6 MB file beside the queued row')
  assert.equal(manager.list().length, 2, 'the refused file created no row')
})

test('SB-10 MGWF-C-022 an errored row that keeps its partial file counts its remaining bytes: a new 5 MB file at 9 MB free is refused, (3.5 + 5) x 1.1 > 9', async (t) => {
  const { manager, respondWith } = managerWithFree(t, 9 * MB)
  const [broken] = await file(manager, 'broken.safetensors', 4.5 * MB)
  await paused(manager, broken)
  writeFileSync(`${broken.dest}.part`, Buffer.alloc(MB))
  respondWith(async () => new Response('server error', { status: 500 }))
  assert.equal(manager.resume(broken.id), true, 'the row resumes')
  await waitUntil(() => broken.status === 'error', 'the row failing')
  assert.equal(statSync(`${broken.dest}.part`).size, MB, 'precondition: the errored row keeps its 1 MB partial file')

  respondWith(hangUntilAborted)
  await rejectsForDisk(file(manager, 'new.safetensors', 5 * MB), 'the 5 MB file beside the errored row')
  assert.deepEqual(manager.list().map((r) => r.name), ['broken.safetensors'], 'only the errored row exists')
})

test('SB-12 MGWF-C-031.4 a finished download never replaces a file of the same name the user placed while it ran', async (t) => {
  const { manager, respondWith } = managerWithFree(t, 10 * MB)
  const body = Buffer.alloc(200_000, 1)
  const held = holdBody(body)
  respondWith(async () => new Response(held.stream, { status: 200, headers: { 'content-length': String(body.length) } }))
  const [rec] = await file(manager, 'model.safetensors', body.length)
  await waitUntil(() => existsSync(`${rec.dest}.part`) && statSync(`${rec.dest}.part`).size > 0, 'the first bytes on disk')

  const users = Buffer.from('the user copied this file here by hand')
  writeFileSync(rec.dest, users)
  held.release()
  await waitUntil(() => rec.status !== 'downloading' && rec.status !== 'queued', 'the download ending')
  const now = readFileSync(rec.dest)
  assert.ok(now.equals(users), `the user's file is unchanged (the row ended ${rec.status}; ${now.length} bytes there, the user's were ${users.length})`)
})

/** A response body that sends its first chunk at once and the rest only after `release()`. */
function holdBody(body: Buffer): { stream: ReadableStream<Uint8Array>; release(): void } {
  let open = (): void => {}
  const gate = new Promise<void>((resolve) => {
    open = resolve
  })
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(body.subarray(0, 1000))
      await gate
      controller.enqueue(body.subarray(1000))
      controller.close()
    },
  })
  return { stream, release: () => open() }
}
