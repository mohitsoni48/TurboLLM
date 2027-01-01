// Characterisation (downloads-safety): contract:dlsf-resume-continues. Pins today's ranged resume
// (DLSF-C-001.1 to .4, DLSF-C-007.1) so the manager split keeps it. base: 731a03c0 (plan section 4);
// runs in both harness modes (download-harness.ts).
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { DownloadRig, fileSha256, listFolder, sha256, writeBytes } from './test-support/download-harness'
import { fileBytes } from './test-support/source-stub'

const MIB = 1024 * 1024
const MODEL = fileBytes(4 * MIB, 'model-Q4')
const MODEL_URL = 'https://huggingface.co/owner/repo/resolve/main/model-Q4.gguf'
const RAW = fileBytes(4 * MIB, 'raw')
const RAW_URL = 'https://raw.dlsf.test/raw.gguf'
const CHECKSUM_FAILED = 'Checksum failed — the downloaded file was corrupt. Removed the partial file: resume to download it again.'

function repoRig(t: TestContext): DownloadRig {
  const rig = new DownloadRig(t, { repos: { 'owner/repo': [{ rfilename: 'model-Q4.gguf', bytes: MODEL }] } })
  rig.source.serve({ url: MODEL_URL, bytes: MODEL, etag: '"a1"', holdAt: [MIB] })
  rig.start()
  return rig
}

/** Enqueues the repo file, lets it reach the hold at 1 MiB, and pauses it there. */
async function pausedAtOneMib(rig: DownloadRig): Promise<{ id: string; part: string; during: Map<string, number> }> {
  const [row] = await rig.manager.enqueue({ repo: 'owner/repo', rfilename: 'model-Q4.gguf' })
  await rig.waitFor(row.id, (r) => r.received >= MIB, 'received 1 MiB')
  const during = listFolder(rig.modelDir)
  assert.equal(rig.manager.pause(row.id), true)
  const part = `${row.dest}.part`
  await rig.waitFor(row.id, (r) => r.status === 'paused' && existsSync(part) && r.received === readFileSync(part).length, 'paused at its partial file length')
  return { id: row.id, part, during }
}

test('DLSF-C-007.1 pausing a downloading row keeps its partial file at the row received length and the row paused', async (t) => {
  const rig = repoRig(t)
  const { id, part } = await pausedAtOneMib(rig)
  const row = rig.row(id)
  assert.equal(row.status, 'paused')
  assert.equal(readFileSync(part).length, row.received)
  assert.equal(row.received, MIB)
})

test('DLSF-C-001.1 resuming a paused row sends Range from the partial length with If-Range "a1", and the finished file equals the source (rr-001, rr-002)', async (t) => {
  const rig = repoRig(t)
  const { id, part } = await pausedAtOneMib(rig)
  const kept = readFileSync(part).length
  rig.source.release(MODEL_URL, true)
  assert.equal(rig.manager.resume(id), true)
  const done = await rig.waitSettled(id)
  assert.equal(done.status, 'done', `row ended ${done.status}: ${done.error}`)
  const requests = rig.source.requestsFor(MODEL_URL)
  assert.equal(requests.length, 2, 'one first request and one resume')
  const resumed = requests[1]
  assert.equal(resumed.range, `bytes=${kept}-`)
  assert.equal(resumed.ifRange, '"a1"')
  assert.equal(resumed.status, 206)
  assert.equal(resumed.bytesSent, MODEL.length - kept, 'the source sent only the rest')
  assert.equal(fileSha256(done.dest), sha256(MODEL))
})

test('DLSF-C-001.3 while a row downloads only its partial file exists, and after done only the final name (te-001)', async (t) => {
  const rig = repoRig(t)
  const { id, during } = await pausedAtOneMib(rig)
  const name = join('owner', 'repo', 'model-Q4.gguf')
  assert.ok(during.has(`${name}.part`), 'the partial file exists while downloading')
  assert.equal(during.has(name), false, 'the destination name does not exist while downloading')
  rig.source.release(MODEL_URL, true)
  rig.manager.resume(id)
  assert.equal((await rig.waitSettled(id)).status, 'done')
  const after = listFolder(rig.modelDir)
  assert.equal(after.get(name), MODEL.length)
  assert.equal(after.has(`${name}.part`), false)
})

test('DLSF-C-001.2 a source that answers a resume 200 restarts the row from byte 0 and the finished file equals the source (rr-003)', async (t) => {
  const rig = new DownloadRig(t)
  rig.source.serve({ url: RAW_URL, bytes: RAW, etag: '"r1"', ignoreRange: true, holdAt: [MIB] })
  rig.start()
  const [row] = await rig.manager.enqueue({ url: RAW_URL, size: RAW.length })
  await rig.waitFor(row.id, (r) => r.received >= MIB, 'received 1 MiB')
  rig.manager.pause(row.id)
  await rig.waitForStatus(row.id, 'paused')
  rig.source.release(RAW_URL, true)
  rig.manager.resume(row.id)
  const done = await rig.waitSettled(row.id)
  assert.equal(done.status, 'done', `row ended ${done.status}: ${done.error}`)
  const resumed = rig.source.requestsFor(RAW_URL)[1]
  assert.match(resumed.range ?? '', /^bytes=\d+-$/, 'the resume asked for a range')
  assert.equal(resumed.status, 200, 'the source ignored it')
  assert.equal(resumed.bytesSent, RAW.length, 'the whole file came again')
  assert.equal(done.received, RAW.length, 'received counts from byte 0, not on top of the old prefix')
  assert.equal(fileSha256(done.dest), sha256(RAW))
  assert.equal(existsSync(`${done.dest}.part`), false)
})

test('DLSF-C-001.4 a resumed row whose prefix had one byte flipped ends checksum_failed though the rest was correct, the untouched run ends done', async (t) => {
  const rig = repoRig(t)
  const { id, part } = await pausedAtOneMib(rig)
  const prefix = readFileSync(part)
  prefix[100] ^= 0xff
  writeFileSync(part, prefix)
  rig.source.release(MODEL_URL, true)
  rig.manager.resume(id)
  const ended = await rig.waitSettled(id)
  assert.equal(ended.status, 'error')
  assert.equal(ended.error, CHECKSUM_FAILED)
  assert.equal(rig.source.requestsFor(MODEL_URL)[1].bytesSent, MODEL.length - prefix.length, 'the source sent correct bytes after the prefix')
  assert.equal(existsSync(ended.dest), false)
})

// contract:dlsf-416-settled (DLSF-C-003.1 to .4) and contract:dlsf-changed-source (DLSF-C-004.1 to .5).

const HTTP_416 = 'Download failed (HTTP 416).'
const FILE_CHANGED_REPO = 'The file changed on the server since this download started. Download it again from Discover.'
const FILE_CHANGED_URL = 'The file changed on the server since this download started. Import it again.'
const NOT_CONTINUING =
  "The server's reply does not continue the partial file (the file may have changed on the server since this download started). Removed the partial file: resume to download it again."
const COMMIT = 'c0ffee0000000000000000000000000000000001'

interface PausedRow {
  id: string
  url: string
  /** Relative to the model folder. */
  file: string
  total: number
  part: Buffer
  sha256?: string
  repo?: string
  validator?: string
  fileVersion?: { etag?: string; lastModified?: string }
  media?: boolean
}

/** A rig whose download list holds `rows` paused, each with its partial file, as a previous run left them. */
function rigWithPaused(t: TestContext, rows: PausedRow[]): DownloadRig {
  const rig = new DownloadRig(t)
  rig.seedList(
    rows.map((row, index) => ({
      id: row.id,
      name: row.file.split('/').at(-1),
      repo: row.repo ?? '',
      url: row.url,
      dest: join(rig.modelDir, row.file),
      total: row.total,
      sha256: row.sha256,
      validator: row.validator,
      fileVersion: row.fileVersion,
      createdAt: `2026-12-01T10:00:0${index}.000Z`,
      ...(row.media ? { group: 'media-models:text_to_image', rescan: false, onSourceChange: 'restart' } : {}),
    })),
  )
  for (const row of rows) writeBytes(join(rig.modelDir, `${row.file}.part`), row.part)
  return rig
}

test('DLSF-C-003.1 a 416 to a resume whose complete partial file matches its SHA-256 ends done with one request (rr-005)', async (t) => {
  const bytes = fileBytes(900, 'p1')
  const url = 'https://raw.dlsf.test/p1.gguf'
  const rig = rigWithPaused(t, [{ id: 'p1', url, file: 'p1.gguf', total: 900, part: bytes, sha256: sha256(bytes), validator: '"p1"' }])
  rig.source.serve({ url, bytes, etag: '"p1"', rangedAnswer416: { length: 900 } })
  rig.start()
  rig.manager.resume('p1')
  const ended = await rig.waitSettled('p1')
  assert.equal(ended.status, 'done', `${ended.status}: ${ended.error}`)
  assert.equal(rig.source.requestsFor(url).length, 1)
  assert.equal(fileSha256(ended.dest), sha256(bytes))
})

/** P2: a 900-byte partial file that is not the source's, on a row that thought the file 1000 bytes long; the source
 *  holds 900 bytes and answers the resume 416 bytes *\/900. */
function p2Rig(t: TestContext, holdAt?: number[]): { rig: DownloadRig; url: string; bytes: Buffer } {
  const bytes = fileBytes(900, 'p2-now')
  const url = 'https://raw.dlsf.test/p2.gguf'
  const rig = rigWithPaused(t, [
    { id: 'p2', url, file: 'p2.gguf', total: 1000, part: fileBytes(900, 'p2-then'), sha256: sha256(bytes), validator: '"p2"' },
  ])
  rig.source.serve({ url, bytes, etag: '"p2"', rangedAnswer416: { length: 900 }, ...(holdAt ? { holdAt } : {}) })
  rig.start()
  return { rig, url, bytes }
}

test('DLSF-C-003.2 a 416 to a resume whose partial file does not match removes it, asks once without Range or If-Range, and finishes with the source bytes (rr-006)', async (t) => {
  const { rig, url, bytes } = p2Rig(t)
  rig.manager.resume('p2')
  const ended = await rig.waitSettled('p2')
  assert.equal(ended.status, 'done', `${ended.status}: ${ended.error}`)
  const requests = rig.source.requestsFor(url)
  assert.equal(requests.length, 2)
  assert.equal(requests[1].range, undefined)
  assert.equal(requests[1].ifRange, undefined)
  assert.equal(fileSha256(ended.dest), sha256(bytes))
})

test('DLSF-C-003.3 after a 416 naming bytes */900 the row total reads 900, also in the list restored by a restart during the new request (rr-006, rr-007)', async (t) => {
  const { rig, url } = p2Rig(t, [100])
  rig.manager.resume('p2')
  await rig.waitFor(
    'p2',
    (row) => rig.source.requestsFor(url).length === 2 && row.received === 100,
    'the request without a range holds at byte 100',
  )
  assert.equal(rig.row('p2').total, 900)
  assert.equal(rig.source.requestsFor(url).length, 2)
  await rig.restart('hard_kill')
  assert.equal(rig.row('p2').total, 900)
  assert.equal(rig.row('p2').status, 'paused')
})

test('DLSF-C-003.4 a 416 to the request without a range too ends the row error with the HTTP message and no partial file (rr-008)', async (t) => {
  const bytes = fileBytes(900, 'p3')
  const url = 'https://raw.dlsf.test/p3.gguf'
  const rig = rigWithPaused(t, [{ id: 'p3', url, file: 'p3.gguf', total: 1200, part: fileBytes(1200, 'p3-then'), validator: '"p3"' }])
  rig.source.serve({ url, bytes, etag: '"p3"', rangedAnswer416: { length: 900 }, unrangedAnswer416: true })
  rig.start()
  rig.manager.resume('p3')
  const ended = await rig.waitSettled('p3')
  assert.equal(ended.status, 'error')
  assert.equal(ended.error, HTTP_416)
  assert.equal(existsSync(`${ended.dest}.part`), false)
})

const OLD = fileBytes(2 * MIB, 'changed-old')
const NEW = fileBytes(2 * MIB, 'changed-new')
const HALF = OLD.subarray(0, MIB)
const A1 = { etag: '"a1"' }

function changedRow(id: string, url: string, file: string, extra: Partial<PausedRow> = {}): PausedRow {
  return { id, url, file, total: OLD.length, part: HALF, sha256: sha256(OLD), validator: '"a1"', fileVersion: A1, ...extra }
}

test('DLSF-C-004.1 a repo row whose resume names another ETag ends error, failure source_changed, file_changed_repo, no partial file (rr-009)', async (t) => {
  const url = 'https://huggingface.co/owner/repo/resolve/main/r.gguf'
  const rig = rigWithPaused(t, [changedRow('r', url, 'owner/repo/r.gguf', { repo: 'owner/repo' })])
  rig.source.serve({ url, bytes: NEW, etag: '"b2"' })
  rig.start()
  rig.manager.resume('r')
  const ended = await rig.waitSettled('r')
  assert.equal(ended.status, 'error')
  assert.equal(ended.failure, 'source_changed')
  assert.equal(ended.error, FILE_CHANGED_REPO)
  assert.equal(existsSync(`${ended.dest}.part`), false)
})

test('DLSF-C-004.2 a raw-address row in the same case shows file_changed_url (rr-010)', async (t) => {
  const url = 'https://raw.dlsf.test/u.gguf'
  const rig = rigWithPaused(t, [changedRow('u', url, 'u.gguf')])
  rig.source.serve({ url, bytes: NEW, etag: '"b2"' })
  rig.start()
  rig.manager.resume('u')
  const ended = await rig.waitSettled('u')
  assert.equal(ended.status, 'error')
  assert.equal(ended.failure, 'source_changed')
  assert.equal(ended.error, FILE_CHANGED_URL)
  assert.equal(existsSync(`${ended.dest}.part`), false)
})

test('DLSF-C-004.3 a repo row whose resume gets a 206 from another byte ends error not_continuing with no partial file (rr-011)', async (t) => {
  const url = 'https://huggingface.co/owner/repo/resolve/main/s.gguf'
  const rig = rigWithPaused(t, [changedRow('s', url, 'owner/repo/s.gguf', { repo: 'owner/repo' })])
  rig.source.serve({ url, bytes: OLD, etag: '"a1"', partialReplyShift: 100 })
  rig.start()
  rig.manager.resume('s')
  const ended = await rig.waitSettled('s')
  assert.equal(ended.status, 'error')
  assert.equal(ended.error, NOT_CONTINUING)
  assert.equal(rig.source.requestsFor(url)[0].status, 206)
  assert.equal(existsSync(`${ended.dest}.part`), false)
})

for (const variant of [
  { name: 'ends done when the new version has its SHA-256 (rr-017)', sha: sha256(NEW), status: 'done' as const },
  { name: 'ends checksum_failed when it does not (rr-018)', sha: sha256(OLD), status: 'error' as const },
]) {
  test(`DLSF-C-004.4 a media row whose source changed restarts from byte 0 in the same attempt with exactly one more request, and ${variant.name}`, async (t) => {
    const url = 'https://models.dlsf.test/m.safetensors'
    const rig = rigWithPaused(t, [changedRow('m', url, 'm.safetensors', { media: true, sha256: variant.sha })])
    rig.source.serve({ url, bytes: NEW, etag: '"b2"' })
    rig.start()
    rig.manager.resume('m')
    const ended = await rig.waitSettled('m')
    assert.equal(ended.status, variant.status, `${ended.status}: ${ended.error}`)
    if (variant.status === 'error') assert.equal(ended.error, CHECKSUM_FAILED)
    const requests = rig.source.requestsFor(url)
    assert.equal(requests.length, 2, 'the resume and exactly one request from byte 0')
    assert.equal(requests[1].range, undefined)
  })
}

test('DLSF-C-004.5 a row from a Hugging Face commit address is not failed as changed when only the ETag differs; its 200 from byte 0 and its SHA-256 decide (rr-019, rr-020)', async (t) => {
  const url = `https://huggingface.co/owner/repo/resolve/${COMMIT}/h.gguf`
  const rig = rigWithPaused(t, [changedRow('h', url, 'owner/repo/h.gguf', { repo: 'owner/repo' })])
  rig.source.serve({ url, bytes: OLD, etag: '"b2"' })
  rig.start()
  rig.manager.resume('h')
  const ended = await rig.waitSettled('h')
  assert.equal(ended.status, 'done', `${ended.status}: ${ended.error}`)
  assert.notEqual(ended.failure, 'source_changed')
  assert.equal(rig.source.requestsFor(url)[0].status, 200, 'the source answered the If-Range of another ETag with the whole file')
  assert.equal(fileSha256(ended.dest), sha256(OLD))
})
