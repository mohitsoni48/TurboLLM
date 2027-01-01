// New outcome (downloads-safety): contract:dlsf-failure-warnings (DLSF-C-021.1 to .6) and the DLSF-C-105
// run with the log write failing. Today each of these failures is swallowed by an empty catch, so the
// outcomes hold and the warnings are missing.
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { type TestContext, test } from 'node:test'
import type { DownloadRecord } from '../downloads'
import { CALL_KINDS } from '../../test/test-support/fs-intercept'
import { DownloadRig, HF_TOKEN, judgeWarningLine, writeBytes } from './test-support/download-harness'
import { fileBytes } from './test-support/source-stub'

const MIB = 1024 * 1024
const FILES = ['a.gguf', 'b.gguf', 'c.gguf', 'd.gguf', 'p.gguf']
const urlOf = (file: string) => `https://huggingface.co/owner/repo/resolve/main/${file}`
const SECRETS = [HF_TOKEN, ...FILES.map(urlOf), 'huggingface.co/owner/repo']

function warningsRig(t: TestContext): DownloadRig {
  const rig = new DownloadRig(t, { repos: { 'owner/repo': FILES.map((file) => ({ rfilename: file, bytes: fileBytes(2 * MIB, file) })) } })
  for (const file of FILES) {
    rig.source.serve({ url: urlOf(file), bytes: fileBytes(2 * MIB, file), etag: `"${file}"`, ...(file === 'c.gguf' || file === 'p.gguf' ? { holdAt: [MIB] } : {}) })
  }
  rig.start()
  return rig
}

async function download(rig: DownloadRig, file: string): Promise<DownloadRecord> {
  const [row] = await rig.manager.enqueue({ repo: 'owner/repo', rfilename: file })
  return rig.waitSettled(row.id)
}

/** The `[downloads]` warnings written while `step` ran. */
async function warningsDuring(rig: DownloadRig, step: () => Promise<unknown>): Promise<string[]> {
  const before = rig.downloadWarnings().length
  await step()
  return rig.downloadWarnings().slice(before)
}

function assertOneWarning(lines: string[], downloadId: string | null, reason: string): void {
  assert.equal(lines.length, 1, `exactly one warning, got ${JSON.stringify(lines)}`)
  if (downloadId) assert.ok(lines[0].includes(downloadId), `the warning names ${downloadId}: ${lines[0]}`)
  assert.ok(lines[0].includes(reason), `the warning carries the reason "${reason}": ${lines[0]}`)
  assert.deepEqual(judgeWarningLine(lines[0], downloadId, SECRETS), { valid: true, problems: [] })
}

test('DLSF-C-021.1 a library rescan that throws after a row finishes leaves it done and writes one warning naming its download ID (rs-001, wl-001)', async (t) => {
  const rig = warningsRig(t)
  rig.rescanFailure = new Error('scan failed')
  let a: DownloadRecord | undefined
  const lines = await warningsDuring(rig, async () => (a = await download(rig, 'a.gguf')))
  assert.equal(a?.status, 'done')
  assertOneWarning(lines, a?.id ?? null, 'scan failed')
})

test('DLSF-C-021.2 a settled observer that throws leaves the outcome done and writes one warning naming the download ID', async (t) => {
  const rig = warningsRig(t)
  rig.settledFailure = new Error('observer failed')
  let b: DownloadRecord | undefined
  const lines = await warningsDuring(rig, async () => (b = await download(rig, 'b.gguf')))
  assert.equal(b?.status, 'done')
  assert.equal(b?.error, null)
  assertOneWarning(lines, b?.id ?? null, 'observer failed')
})

test('DLSF-C-021.3 a failing later removal of a cancelled row partial file leaves it cancelled and writes one warning naming the download ID', async (t) => {
  const rig = warningsRig(t)
  const [c] = await rig.manager.enqueue({ repo: 'owner/repo', rfilename: 'c.gguf' })
  await rig.waitFor(c.id, (row) => row.received >= MIB, 'received 1 MiB')
  // rmSync alone, which is what the downloader calls: some Node versions run rmSync through unlinkSync, and counting
  // that inner call would make the first removal the failing one.
  rig.fs.rule({ path: 'c.gguf.part', methods: ['rmSync'], skip: 1, fail: 'EACCES' })
  const lines = await warningsDuring(rig, async () => {
    rig.manager.cancel(c.id)
    await rig.manager.pauseAll()
    await new Promise((wake) => setImmediate(wake))
  })
  assert.equal(rig.row(c.id).status, 'cancelled')
  assert.ok(rig.fs.callsOn('c.gguf.part', CALL_KINDS.removal).some((call) => call.failed === 'EACCES'), 'the later removal was made and failed')
  assertOneWarning(lines, c.id, 'EACCES')
})

test('DLSF-C-021.4 a download list write that fails keeps the previous list file byte for byte and writes one warning', async (t) => {
  const rig = warningsRig(t)
  const [p] = await rig.manager.enqueue({ repo: 'owner/repo', rfilename: 'p.gguf' })
  await rig.waitFor(p.id, (row) => row.received >= MIB, 'received 1 MiB')
  const before = readFileSync(rig.manifestPath())
  const folder = rig.manifestPath().replace(/manifest\.json$/, '')
  chmodSync(folder, 0o555)
  t.after(() => chmodSync(folder, 0o755))
  const lines = await warningsDuring(rig, async () => {
    rig.manager.pause(p.id)
    await rig.manager.pauseAll()
  })
  chmodSync(folder, 0o755)
  assert.deepEqual(readFileSync(rig.manifestPath()), before)
  assert.equal(rig.row(p.id).status, 'paused')
  assertOneWarning(lines, null, 'download list')
})

test('DLSF-C-021.5 a provenance write that fails leaves the row done and writes one warning naming the download ID', async (t) => {
  const rig = warningsRig(t)
  mkdirSync(rig.provenancePath(), { recursive: true })
  writeBytes(`${rig.provenancePath()}/occupied`, Buffer.from('a folder where the provenance file should be'))
  t.after(() => rmSync(rig.provenancePath(), { recursive: true, force: true }))
  let d: DownloadRecord | undefined
  const lines = await warningsDuring(rig, async () => (d = await download(rig, 'd.gguf')))
  assert.equal(d?.status, 'done')
  assertOneWarning(lines, d?.id ?? null, 'provenance')
})

test('DLSF-C-021.6 every warning of the failing rescan, observer and removal passes dlsf_warning_line with the token and every source address as secrets (wl-001 to wl-008)', async (t) => {
  const rig = warningsRig(t)
  rig.rescanFailure = new Error('scan failed')
  rig.settledFailure = new Error('observer failed')
  await download(rig, 'a.gguf')
  const [c] = await rig.manager.enqueue({ repo: 'owner/repo', rfilename: 'c.gguf' })
  await rig.waitFor(c.id, (row) => row.received >= MIB, 'received 1 MiB')
  rig.fs.rule({ path: 'c.gguf.part', methods: CALL_KINDS.removal, skip: 1, fail: 'EACCES' })
  rig.manager.cancel(c.id)
  await rig.manager.pauseAll()
  const lines = rig.downloadWarnings()
  assert.ok(lines.length >= 3, `the rescan, observer and removal failures were each reported: ${JSON.stringify(lines)}`)
  for (const line of lines) {
    const id = [/dl-[0-9a-z]+-[0-9a-z]+/.exec(line)?.[0] ?? null][0]
    assert.deepEqual(judgeWarningLine(line, id, SECRETS), { valid: true, problems: [] }, line)
  }
})

test('DLSF-C-021.2 with the daemon log write itself failing, every row outcome is the same and the manager keeps running (DLSF-C-105)', async (t) => {
  const rig = warningsRig(t)
  rig.logFailure = new Error('log write failed')
  rig.rescanFailure = new Error('scan failed')
  rig.settledFailure = new Error('observer failed')
  const a = await download(rig, 'a.gguf')
  const b = await download(rig, 'b.gguf')
  assert.deepEqual([a.status, a.error, b.status, b.error], ['done', null, 'done', null])
  assert.ok(rig.downloadWarnings().length >= 2, 'the warnings were attempted although the log write fails')
})
