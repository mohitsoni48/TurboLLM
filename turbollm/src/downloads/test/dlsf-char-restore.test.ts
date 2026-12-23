// Characterisation (downloads-safety): contract:dlsf-restart-restores and
// contract:dlsf-legacy-download-list (DLSF-C-002.1 to .5). base: 731a03c0; runs in both harness modes.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { DownloadManager, DownloadRecord } from '../downloads'
import { DownloadRig, fileSha256, sha256, writeBytes } from './test-support/download-harness'
import { fileBytes } from './test-support/source-stub'

const MIB = 1024 * 1024
const here = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(here, '..', '..', '..', '..')
const BASE_COMMIT = '731a03c0'
const A = fileBytes(3 * MIB, 'restore-A')
const B = fileBytes(3 * MIB, 'restore-B')
const C = fileBytes(MIB, 'restore-C')
const D = fileBytes(64 * 1024, 'restore-D')
const E = fileBytes(2 * MIB, 'restore-E')
const M1 = fileBytes(2 * MIB, 'restore-M-v1')
const M2 = fileBytes(2 * MIB, 'restore-M-v2')
const url = (name: string) => `https://huggingface.co/owner/repo/resolve/main/${name}`
const RAW_C = 'https://raw.dlsf.test/c.gguf'
const MEDIA_URL = 'https://models.dlsf.test/flux-vae.safetensors'

interface Scene {
  rig: DownloadRig
  ids: { a: string; b: string; c: string; d: string; e: string; m: string }
  mediaDest: string
}

async function sceneOfSixRows(t: TestContext): Promise<Scene> {
  const rig = new DownloadRig(t, {
    concurrency: 2,
    repos: {
      'owner/repo': [
        { rfilename: 'a.gguf', bytes: A },
        { rfilename: 'b.gguf', bytes: B },
        { rfilename: 'd.gguf', bytes: D },
        { rfilename: 'e.gguf', bytes: E },
      ],
    },
  })
  rig.source.serve({ url: url('a.gguf'), bytes: A, etag: '"a1"', holdAt: [MIB] })
  rig.source.serve({ url: url('b.gguf'), bytes: B, etag: '"b1"', holdAt: [MIB] })
  rig.source.serve({ url: url('d.gguf'), bytes: D, etag: '"d1"' })
  rig.source.serve({ url: url('e.gguf'), bytes: E, etag: '"e1"', holdAt: [MIB] })
  rig.source.serve({ url: RAW_C, bytes: C, etag: '"c1"' })
  rig.source.serve({ url: MEDIA_URL, bytes: M1, etag: '"m1"', holdAt: [MIB], switchTo: { afterRequests: 1, bytes: M2, etag: '"m2"' } })
  rig.start()
  const m = rig.manager
  const enqueueRepo = async (file: string) => (await m.enqueue({ repo: 'owner/repo', rfilename: file }))[0]
  const d = await enqueueRepo('d.gguf')
  await rig.waitForStatus(d.id, 'done')
  const e = await enqueueRepo('e.gguf')
  await rig.waitFor(e.id, (r) => r.received >= MIB, 'received 1 MiB')
  m.cancel(e.id)
  await rig.waitForStatus(e.id, 'cancelled')
  const b = await enqueueRepo('b.gguf')
  await rig.waitFor(b.id, (r) => r.received >= MIB, 'received 1 MiB')
  m.pause(b.id)
  await rig.waitFor(b.id, (r) => r.status === 'paused' && r.received === statSync(`${r.dest}.part`).size, 'paused')
  const a = await enqueueRepo('a.gguf')
  await rig.waitFor(a.id, (r) => r.received >= MIB, 'received 1 MiB')
  const mediaDest = join(rig.root, 'comfy', 'models', 'vae', 'flux-vae.safetensors')
  const [mRow] = m.enqueueGroup({
    root: join(rig.root, 'comfy', 'models'),
    group: 'media-models:text_to_image',
    files: [{ name: 'flux-vae.safetensors', url: MEDIA_URL, dest: mediaDest, bytes: M2.length, sha256: sha256(M2) }],
  })
  await rig.waitFor(mRow.id, (r) => r.received >= MIB, 'received 1 MiB')
  const [c] = await m.enqueue({ url: RAW_C, size: C.length })
  assert.equal(rig.row(c.id).status, 'queued', 'two rows download, so C waits queued')
  return { rig, ids: { a: a.id, b: b.id, c: c.id, d: d.id, e: e.id, m: mRow.id }, mediaDest }
}

function partSize(row: DownloadRecord): number {
  return existsSync(`${row.dest}.part`) ? statSync(`${row.dest}.part`).size : 0
}

for (const kind of ['stop', 'hard_kill'] as const) {
  test(`DLSF-C-002.1 after a ${kind} restart, downloading, paused, queued and media rows read paused with received equal to their partial file (rl-002, rl-003)`, async (t) => {
    const { rig, ids } = await sceneOfSixRows(t)
    await rig.restart(kind)
    for (const id of [ids.a, ids.b, ids.c, ids.m]) {
      const row = rig.row(id)
      assert.equal(row.status, 'paused', `${row.name} reads paused`)
      assert.equal(row.received, partSize(row), `${row.name} received equals its partial file`)
    }
    assert.equal(rig.row(ids.c).received, 0)
  })

  test(`DLSF-C-002.2 after a ${kind} restart, the done and cancelled rows are absent (rl-001)`, async (t) => {
    const { rig, ids } = await sceneOfSixRows(t)
    await rig.restart(kind)
    const listed = new Set(rig.manager.list().map((row) => row.id))
    assert.equal(listed.has(ids.d), false)
    assert.equal(listed.has(ids.e), false)
    assert.equal(listed.size, 4)
  })

  test(`DLSF-C-002.3 after a ${kind} restart, Resume of A asks from its partial length and finishes with the source bytes`, async (t) => {
    const { rig, ids } = await sceneOfSixRows(t)
    await rig.restart(kind)
    const kept = rig.row(ids.a).received
    assert.ok(kept > 0)
    rig.source.release(url('a.gguf'), true)
    rig.manager.resume(ids.a)
    const done = await rig.waitSettled(ids.a)
    assert.equal(done.status, 'done', `A ended ${done.status}: ${done.error}`)
    assert.equal(rig.source.requestsFor(url('a.gguf')).at(-1)?.range, `bytes=${kept}-`)
    assert.equal(fileSha256(done.dest), sha256(A))
  })

  test(`DLSF-C-002.5 after a ${kind} restart, the media row keeps its group, asks no rescan, and restarts from byte 0 on a source change (rl-004)`, async (t) => {
    const { rig, ids } = await sceneOfSixRows(t)
    await rig.restart(kind)
    const restored = rig.row(ids.m)
    assert.equal(restored.group, 'media-models:text_to_image')
    assert.equal(restored.rescan, false)
    assert.equal(restored.onSourceChange, 'restart')
    rig.source.release(MEDIA_URL, true)
    const rescansBefore = rig.rescans
    rig.manager.resume(ids.m)
    const ended = await rig.waitSettled(ids.m)
    assert.equal(ended.status, 'done', `M ended ${ended.status}: ${ended.error} (a source change must restart it, not fail it)`)
    assert.equal(rig.source.requestsFor(MEDIA_URL).at(-1)?.range, undefined, 'the restart asked from byte 0')
    assert.equal(fileSha256(ended.dest), sha256(M2))
    assert.equal(rig.rescans, rescansBefore, 'a media row finish requests no rescan')
  })
}

function writeLegacyList(rig: DownloadRig): { comfyModels: string } {
  const comfyModels = join(rig.root, 'comfy', 'models')
  const fixture = readFileSync(join(REPO_ROOT, 'specs', 'downloads-safety', 'validation', 'fixtures', 'download-list-before.json'), 'utf8')
  const list = fixture.replaceAll(placeholder('model_dir'), rig.modelDir).replaceAll(placeholder('comfy_models'), comfyModels)
  writeBytes(rig.manifestPath(), Buffer.from(list))
  writeBytes(join(rig.modelDir, 'owner', 'repo', 'model-Q4.gguf.part'), Buffer.alloc(1500, 1))
  writeBytes(join(comfyModels, 'vae', 'flux-vae.safetensors.part'), Buffer.alloc(700, 2))
  return { comfyModels }
}

/** The fixture's `${name}` placeholder text. */
function placeholder(name: string): string {
  return ['$', '{', name, '}'].join('')
}

function assertLegacyRows(rows: DownloadRecord[], who: string): void {
  assert.deepEqual(
    rows.map((row) => [row.id, row.status, row.received]),
    [
      ['dl-legacy-1', 'paused', 0],
      ['dl-legacy-2', 'paused', 1500],
      ['dl-legacy-3', 'paused', 700],
    ],
    `${who} restores the three rows paused, oldest first`,
  )
  const media = rows[2]
  assert.equal(media.group, 'text_to_image')
  assert.equal(media.rescan, false)
  assert.equal(media.onSourceChange, 'restart')
  assert.equal(rows[0].fileVersion, undefined, 'a row with no file version is restored as it is')
}

/** The download manager of the baseline build, loaded from git beside the current one. */
async function baselineManagerClass(t: TestContext): Promise<new (...args: unknown[]) => DownloadManager> {
  const source = execFileSync('git', ['show', `${BASE_COMMIT}:turbollm/src/downloads/downloads.ts`], { cwd: REPO_ROOT, encoding: 'utf8' })
  const path = join(here, '..', `.dlsf-baseline-${process.pid}.ts`)
  writeBytes(path, Buffer.from(source))
  t.after(() => rmSync(path, { force: true }))
  const module = (await import(pathToFileURL(path).href)) as { DownloadManager: new (...args: unknown[]) => DownloadManager }
  return module.DownloadManager
}

test('DLSF-C-002.4 a download list written before the refactor is restored with the same three rows paused, and the baseline build reads the list written after (rl-004)', async (t) => {
  const rig = new DownloadRig(t)
  writeLegacyList(rig)
  rig.start()
  assertLegacyRows(rig.manager.list(), 'the candidate')
  await rig.manager.pauseAll()
  await rig.manager.stop()
  const Baseline = await baselineManagerClass(t)
  const store = { dir: () => rig.dataDir, snapshot: () => ({ primaryModelDir: rig.modelDir, modelDirs: [rig.modelDir] }), read: () => ({}) }
  const rolledBack = new Baseline(store, () => undefined, () => ({}))
  assertLegacyRows(rolledBack.list(), 'the baseline build')
  await rolledBack.stop()
})
