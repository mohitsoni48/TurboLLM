// Characterisation (downloads-safety): contract:dlsf-body-end-failures (DLSF-C-005.1 to .5) and
// contract:dlsf-disk-rule (DLSF-C-006.1 to .4). base: 731a03c0; runs in both harness modes. The full disk
// is an ENOSPC from fs-intercept here; the small-volume run belongs to the measure job (DLSF-SF-10).
// DLSF-C-006.4's "exactly one warning" is red on the baseline build (DLSF-SB-5, fixed by this feature).
import assert from 'node:assert/strict'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { ggufFile } from '../../test-support/gguf-file'
import { CALL_KINDS } from '../../test/test-support/fs-intercept'
import { DownloadRig, fileSha256, sha256 } from './test-support/download-harness'
import { fileBytes } from './test-support/source-stub'

const MIB = 1024 * 1024
const SIZE_MISMATCH = 'Download corrupt — size did not match. Removed the partial file: resume to download it again.'
const CHECKSUM_FAILED = 'Checksum failed — the downloaded file was corrupt. Removed the partial file: resume to download it again.'
const MEDIA_INCOMPLETE = 'The connection closed before the whole file arrived. Try again to download the rest.'
const GGUF_INCOMPLETE = 'The server closed the connection before the whole file arrived. Resume to download the rest.'
const STORAGE_FULL = 'Storage is full. Free some space, then Resume.'
const FREE_SPACE_UNREADABLE = 'The free disk space at the destination cannot be read.'
const BODY = fileBytes(4 * MIB, 'body-end')
const repoUrl = (file: string) => `https://huggingface.co/owner/repo/resolve/main/${file}`

test('DLSF-C-005.1 a chat body shorter than declared ends size_mismatch, failure network, received 0, no partial file (te-003)', async (t) => {
  const rig = new DownloadRig(t, { repos: { 'owner/repo': [{ rfilename: 'short.gguf', bytes: BODY }] } })
  rig.source.serve({ url: repoUrl('short.gguf'), bytes: BODY, etag: '"s1"', cutAfter: 3 * MIB })
  rig.start()
  const [row] = await rig.manager.enqueue({ repo: 'owner/repo', rfilename: 'short.gguf' })
  const ended = await rig.waitSettled(row.id)
  assert.equal(ended.status, 'error')
  assert.equal(ended.error, SIZE_MISMATCH)
  assert.equal(ended.failure, 'network')
  assert.equal(ended.received, 0)
  assert.equal(existsSync(`${ended.dest}.part`), false)
})

test('DLSF-C-005.2 a media body cut short ends media_incomplete, failure network, keeps its partial file, and Try again asks from 3 MiB and finishes (te-004)', async (t) => {
  const rig = new DownloadRig(t)
  const url = 'https://models.dlsf.test/vae.safetensors'
  rig.source.serve({ url, bytes: BODY, etag: '"v1"', cutAfter: 3 * MIB })
  rig.start()
  const dest = join(rig.root, 'comfy', 'models', 'vae', 'vae.safetensors')
  const [row] = rig.manager.enqueueGroup({
    root: join(rig.root, 'comfy', 'models'),
    group: 'media-models:text_to_image',
    files: [{ name: 'vae.safetensors', url, dest, bytes: BODY.length, sha256: sha256(BODY) }],
  })
  const ended = await rig.waitSettled(row.id)
  assert.equal(ended.status, 'error')
  assert.equal(ended.error, MEDIA_INCOMPLETE)
  assert.equal(ended.failure, 'network')
  assert.equal(statSync(`${dest}.part`).size, 3 * MIB)
  rig.manager.resume(row.id)
  const retried = await rig.waitSettled(row.id)
  assert.equal(retried.status, 'done', `${retried.status}: ${retried.error}`)
  assert.equal(rig.source.requestsFor(url).at(-1)?.range, `bytes=${3 * MIB}-`)
  assert.equal(fileSha256(dest), sha256(BODY))
})

test('DLSF-C-005.3 a wrong SHA-256 ends checksum_failed, failure checksum, with neither partial file nor final name (te-005, te-011)', async (t) => {
  const rig = new DownloadRig(t, { repos: { 'owner/repo': [{ rfilename: 'bad.gguf', bytes: BODY, sha256: sha256(Buffer.from('another file')) }] } })
  rig.source.serve({ url: repoUrl('bad.gguf'), bytes: BODY, etag: '"b1"' })
  rig.start()
  const [row] = await rig.manager.enqueue({ repo: 'owner/repo', rfilename: 'bad.gguf' })
  const ended = await rig.waitSettled(row.id)
  assert.equal(ended.status, 'error')
  assert.equal(ended.error, CHECKSUM_FAILED)
  assert.equal(ended.failure, 'checksum')
  assert.equal(existsSync(`${ended.dest}.part`), false)
  assert.equal(existsSync(ended.dest), false)
})

test('DLSF-C-005.4 a GGUF of unknown length cut 100 bytes after its header ends gguf_incomplete and keeps its partial file (te-006, te-007)', async (t) => {
  const gguf = ggufFile([{ name: 'w', dims: [64 * 1024], type: 0 }], [['general.architecture', 'llama']])
  const headerEnd = gguf.length - 64 * 1024 * 4
  const rig = new DownloadRig(t)
  const url = 'https://raw.dlsf.test/gguf-one-tensor.gguf'
  rig.source.serve({ url, bytes: gguf, etag: '"g1"', cutAfter: headerEnd + 100 })
  rig.start()
  const [row] = await rig.manager.enqueue({ url })
  const ended = await rig.waitSettled(row.id)
  assert.equal(ended.status, 'error', `the cut GGUF ended ${ended.status}`)
  assert.equal(ended.error, GGUF_INCOMPLETE)
  assert.equal(statSync(`${ended.dest}.part`).size, headerEnd + 100)
})

test('DLSF-C-005.5 a write that fails with ENOSPC ends storage_full, failure insufficient_disk, and keeps the partial file (te-008)', async (t) => {
  const rig = new DownloadRig(t, { repos: { 'owner/repo': [{ rfilename: 'full.gguf', bytes: BODY }] } })
  rig.source.serve({ url: repoUrl('full.gguf'), bytes: BODY, etag: '"f1"' })
  rig.fs.rule({ path: 'full.gguf.part', methods: CALL_KINDS.write, skip: 2, fail: 'ENOSPC' })
  rig.start()
  const [row] = await rig.manager.enqueue({ repo: 'owner/repo', rfilename: 'full.gguf' })
  const ended = await rig.waitSettled(row.id)
  assert.equal(ended.status, 'error')
  assert.equal(ended.error, STORAGE_FULL)
  assert.equal(ended.failure, 'insufficient_disk')
  assert.ok(existsSync(`${ended.dest}.part`), 'the partial file is kept')
})

/** A rig with a row paused with 5 GB still to write on the model folder's volume (no bytes yet). */
function rigWithPausedFiveGb(t: TestContext): DownloadRig {
  const rig = new DownloadRig(t)
  rig.seedList([
    {
      id: 'paused-5gb',
      name: 'five.gguf',
      repo: '',
      url: 'https://raw.dlsf.test/five.gguf',
      dest: join(rig.modelDir, 'five.gguf'),
      total: 5_000_000_000,
      createdAt: '2026-12-01T10:00:00.000Z',
    },
  ])
  rig.start()
  return rig
}

test('DLSF-C-006.1 an enqueue that does not fit beside a paused row is refused insufficient_disk with need and free, and creates no row (dr-001 to dr-003, dr-007)', async (t) => {
  const rig = rigWithPausedFiveGb(t)
  rig.setFreeSpace(rig.modelDir, 16_000_000_000)
  const before = rig.manager.list().length
  await assert.rejects(rig.manager.enqueue({ url: 'https://raw.dlsf.test/big.gguf', size: 10_000_000_000 }), (error: Error & { code?: string; params?: Record<string, number> }) => {
    assert.equal(error.code, 'insufficient_disk')
    assert.deepEqual(error.params, { need: 16_500_000_000, free: 16_000_000_000 })
    assert.equal(error.message, 'Not enough free disk space: need ~16.5 GB, only 16.0 GB free.')
    return true
  })
  assert.equal(rig.manager.list().length, before)
  assert.equal(rig.source.requests.length, 0)
})

test('DLSF-C-006.2 a row of unknown length whose reply names a length that does not fit ends insufficient_disk before any byte is written (dr-004)', async (t) => {
  const rig = rigWithPausedFiveGb(t)
  const url = 'https://raw.dlsf.test/unknown.gguf'
  rig.source.serve({ url, bytes: fileBytes(MIB, 'unknown'), etag: '"u1"', declaredLength: 3_000_000_000 })
  rig.setFreeSpace(rig.modelDir, 3_000_000_000)
  const [row] = await rig.manager.enqueue({ url, size: 0 })
  const ended = await rig.waitSettled(row.id)
  assert.equal(ended.status, 'error')
  assert.equal(ended.failure, 'insufficient_disk')
  const part = `${ended.dest}.part`
  assert.equal(existsSync(part) ? statSync(part).size : 0, 0, 'no body byte reached the partial file')
})

test('DLSF-C-006.3 resuming a row whose remaining bytes no longer fit is refused insufficient_disk and the row stays paused (dr-005)', async (t) => {
  const rig = rigWithPausedFiveGb(t)
  rig.setFreeSpace(rig.modelDir, 4_000_000_000)
  assert.throws(() => rig.manager.resume('paused-5gb'), (error: Error & { code?: string }) => error.code === 'insufficient_disk')
  const row = rig.row('paused-5gb')
  assert.equal(row.status, 'paused')
  assert.equal(row.received, 0)
})

test('DLSF-C-006.4 an unreadable free space refuses with free_space_unreadable and the log has exactly one warning naming the model folder (dr-006)', async (t) => {
  const rig = rigWithPausedFiveGb(t)
  rig.setFreeSpace(rig.modelDir, null)
  await assert.rejects(rig.manager.enqueue({ url: 'https://raw.dlsf.test/any.gguf', size: 1 }), (error: Error) => {
    assert.equal(error.message, FREE_SPACE_UNREADABLE)
    return true
  })
  const warnings = rig.downloadWarnings()
  assert.equal(warnings.length, 1, `exactly one warning, got: ${JSON.stringify(warnings)}`)
  assert.ok(warnings[0].includes(rig.modelDir), 'the warning names the model folder')
})
