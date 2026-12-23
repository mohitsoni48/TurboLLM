// Characterisation (downloads-safety): contract:dlsf-rescan-and-provenance (DLSF-C-010.1 to .5).
// base: 731a03c0. In `seamed` mode the held rescan runs on the manual clock; on the baseline build the clock
// steps use real time, as checks.md says (the 15 s hold is waited for once).
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { DownloadRig, sha256 } from './test-support/download-harness'
import { fileBytes } from './test-support/source-stub'

const RESCAN_INTERVAL_MS = 15_000
const SINGLE = fileBytes(64 * 1024, 'single')
const SHARDS = [1, 2, 3].map((index) => ({
  rfilename: `model-0000${index}-of-00003.gguf`,
  bytes: fileBytes(64 * 1024, `shard-${index}`),
}))
const hf = (repo: string, file: string) => `https://huggingface.co/${repo}/resolve/main/${file}`

function rescanRig(t: TestContext): DownloadRig {
  const rig = new DownloadRig(t, {
    concurrency: 3,
    repos: { 'owner/single': [{ rfilename: 'single.gguf', bytes: SINGLE }], 'owner/sharded': SHARDS },
  })
  rig.source.serve({ url: hf('owner/single', 'single.gguf'), bytes: SINGLE, etag: '"single"' })
  for (const shard of SHARDS) {
    rig.source.serve({ url: hf('owner/sharded', shard.rfilename), bytes: shard.bytes, etag: `"${shard.rfilename}"`, holdAt: [shard.bytes.length - 1] })
  }
  rig.start()
  return rig
}

/** Moves time to `ms` after `start`: the manual clock in `seamed` mode, real time on the baseline build. */
async function timeReaches(rig: DownloadRig, start: number, ms: number): Promise<void> {
  if (rig.mode === 'seamed') {
    await rig.clock.advance(start + ms - rig.clock.now())
    return
  }
  const wait = start + ms - Date.now()
  if (wait > 0) await new Promise((wake) => setTimeout(wake, wait))
}

function now(rig: DownloadRig): number {
  return rig.mode === 'seamed' ? rig.clock.now() : Date.now()
}

test('DLSF-C-010.1 a single finished chat model file triggers exactly one rescan (rs-001)', async (t) => {
  const rig = rescanRig(t)
  const [row] = await rig.manager.enqueue({ repo: 'owner/single', rfilename: 'single.gguf' })
  assert.equal((await rig.waitSettled(row.id)).status, 'done')
  assert.equal(rig.rescans, 1)
})

test('DLSF-C-010.2 three shards finishing at 1 s, 4 s and 9 s trigger one rescan, when the last settles, and none at 24 s (rs-002 to rs-005, rs-007, rs-008)', { timeout: 60_000 }, async (t) => {
  const rig = rescanRig(t)
  const rows = await rig.manager.enqueue({ repo: 'owner/sharded', rfilename: SHARDS[0].rfilename })
  assert.equal(rows.length, 3)
  const start = now(rig)
  const finishAt = [1000, 4000, 9000]
  for (const [index, at] of finishAt.entries()) {
    await timeReaches(rig, start, at)
    rig.source.release(rows[index].url, true)
    assert.equal((await rig.waitSettled(rows[index].id)).status, 'done')
    assert.equal(rig.rescans, index === 2 ? 1 : 0, `rescans after shard ${index + 1} settled`)
  }
  await timeReaches(rig, start, 9000 + RESCAN_INTERVAL_MS)
  assert.equal(rig.rescans, 1, 'no second rescan when the held interval ends')
})

test('DLSF-C-010.3 a finished media model set triggers no rescan (rs-006, te-002)', async (t) => {
  const rig = rescanRig(t)
  const root = join(rig.root, 'comfy', 'models')
  const files = ['unet', 'vae'].map((name) => {
    const bytes = fileBytes(32 * 1024, name)
    const url = `https://models.dlsf.test/${name}.safetensors`
    rig.source.serve({ url, bytes, etag: `"${name}"` })
    return { name: `${name}.safetensors`, url, dest: join(root, name, `${name}.safetensors`), bytes: bytes.length, sha256: sha256(bytes) }
  })
  const rows = rig.manager.enqueueGroup({ root, group: 'media-models:text_to_image', files })
  for (const row of rows) assert.equal((await rig.waitSettled(row.id)).status, 'done')
  assert.equal(rig.rescans, 0)
})

async function downloadSingle(rig: DownloadRig): Promise<string> {
  const [row] = await rig.manager.enqueue({ repo: 'owner/single', rfilename: 'single.gguf' })
  assert.equal((await rig.waitSettled(row.id)).status, 'done')
  return row.dest
}

test('DLSF-C-010.4 provenance lists the repo, file name, SHA-256 and destination, one entry per destination after the same file is downloaded twice', async (t) => {
  const rig = rescanRig(t)
  const dest = await downloadSingle(rig)
  rmSync(dest)
  await downloadSingle(rig)
  const entries = rig.manager.provenance()
  assert.equal(entries.length, 1)
  assert.deepEqual(
    { repo: entries[0].repo, filename: entries[0].filename, sha256: entries[0].sha256, dest: entries[0].dest },
    { repo: 'owner/single', filename: 'single.gguf', sha256: sha256(SINGLE), dest },
  )
})

test('DLSF-C-010.5 provenance entries are still listed after a restart', async (t) => {
  const rig = rescanRig(t)
  await downloadSingle(rig)
  const before = rig.manager.provenance()
  await rig.restart('stop')
  assert.deepEqual(rig.manager.provenance(), before)
  assert.equal(before.length, 1)
})
