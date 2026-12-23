// flow:errs-daemon-stderr (checks.md), ERRS-W-001.1: forced failures in daemons run as separate processes, standard
// output and standard error captured apart. D boots on a config load whose permission tightening fails (the plan's
// `ConfigStore.load(path, { files })` boundary) with a message row holding an unreadable attachments value
// (errs_attachment_collect ac-002's `m2`), and its own attachment cleanup runs once as boot wires it (the first run's
// two-minute delay shortened in that process only). F boots as a forwarding device (the desktop daemon's media-platform
// test seam) whose link points at a host that is not running. Each line must be on that process's standard error and
// not on its standard output.
//
// Run: TURBOLLM_CORE_PATH=<core stub> npx tsx --test --test-concurrency=1 src/test/errs/daemon-stderr.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { linesNaming, moduleUrl, runDaemonProcess } from '../test-support/errs/process-daemon'

const MALFORMED_ROW = 'errs-row-m2'
const HOST = 'errs-host-H'

const D_ENTRY = `
import { chmodSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { ConfigStore } from ${moduleUrl('config/config.ts')}
import { AttachmentJanitor } from ${moduleUrl('chat/attachment-janitor.ts')}
import { bootOnStore } from ${moduleUrl('test/test-support/errs/config-fixture.ts')}
import { writeTestDataDir } from ${moduleUrl('test-support/test-daemon.ts')}
const realSetTimeout = globalThis.setTimeout
globalThis.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => realSetTimeout(fn, ms === 120000 ? 1500 : ms, ...rest)) as typeof setTimeout
// A control that the cleanup ran in this process: its runs are counted, not changed.
let janitorRuns = 0
const run = AttachmentJanitor.prototype.run
AttachmentJanitor.prototype.run = async function counted(this: AttachmentJanitor, ...args: unknown[]) {
  janitorRuns++
  return (run as (...a: unknown[]) => Promise<unknown>).apply(this, args)
} as typeof run
const dataDir = writeTestDataDir()
const configPath = join(dataDir, 'config.json')
chmodSync(configPath, 0o644)
const files = {
  chmod: () => { throw Object.assign(new Error("EPERM: operation not permitted, chmod '" + configPath + "'"), { code: 'EPERM' }) },
  remove: (path: string) => rmSync(path, { force: true }),
}
const store = (ConfigStore.load as unknown as (p: string, o: unknown) => ConfigStore)(configPath, { files })
const started = await bootOnStore(store)
const db = started.daemon.deps.db
const conv = db.createConversation({ title: 'errs' }).id
db.handle.prepare('INSERT INTO messages (id,conv_id,seq,role,content,attachments,stats,created_at,tenant,owner) VALUES (?,?,?,?,?,?,?,?,?,?)')
  .run(${JSON.stringify(MALFORMED_ROW)}, conv, 99, 'user', 'errs', '["attachment:f1.png"', '{}', new Date().toISOString(), 'local', 'default')
await new Promise((resolve) => realSetTimeout(resolve, 4000))
await started.stop()
process.stdout.write('errs-janitor-runs=' + janitorRuns + '\\n')
process.exit(0)
`

const F_ENTRY = `
import { createServer } from 'node:net'
import { bootMediaDaemon } from ${moduleUrl('media/test/test-support/media-daemon.ts')}
const probe = createServer()
await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', () => resolve()))
const port = (probe.address() as { port: number }).port
await new Promise<void>((resolve) => probe.close(() => resolve()))
const forwarder = await bootMediaDaemon({
  platform: 'android',
  backend: 'forward',
  linkId: 'errs-link',
  configure: (c) => {
    c.daemon.experimental.turboLink = true
    c.daemon.machineName = 'errs-phone-F'
    c.links.push({ id: 'errs-link', name: ${JSON.stringify(HOST)}, baseUrl: 'http://127.0.0.1:' + port, token: 'tllm_errs_link_token', machineId: null, machineIdChanged: false, grantedCapabilities: [], linkApiVersion: null, status: 'unknown', lastSeenAt: null, lastError: null })
  },
})
await new Promise((resolve) => setTimeout(resolve, 5000))
await forwarder.stop()
process.exit(0)
`

test('ERRS-W-001.1 the config line and the unreadable-row line of a daemon process are on its standard error, not its standard output', async () => {
  const d = await runDaemonProcess(D_ENTRY)
  const detail = `exit ${d.code}\nstdout:\n${d.stdout}\nstderr:\n${d.stderr}`
  assert.equal(d.code, 0, `D ran to its end; ${detail}`)
  assert.match(d.stdout, /errs-janitor-runs=[1-9]/, 'control: the attachment cleanup ran once in D')
  assert.equal(linesNaming(d.stderr, ['[config]', 'EPERM']).length, 1, `D's config line once on standard error; ${detail}`)
  assert.deepEqual(linesNaming(d.stdout, ['[config]', 'EPERM']), [], 'and not on standard output')
  assert.equal(linesNaming(d.stderr, ['[attachments]', MALFORMED_ROW]).length, 1, `D's unreadable-row line once on standard error; ${detail}`)
  assert.deepEqual(linesNaming(d.stdout, [MALFORMED_ROW]), [], "the unreadable-row line is not on standard output (wl-004's failing side)")
})

test("ERRS-W-001.1 a forwarding device process's first failed open of the host's stream is one line on its standard error, not its standard output", async () => {
  const f = await runDaemonProcess(F_ENTRY)
  const detail = `exit ${f.code}\nstdout:\n${f.stdout}\nstderr:\n${f.stderr}`
  assert.equal(f.code, 0, `F ran to its end; ${detail}`)
  assert.equal(linesNaming(f.stderr, ['[media]', HOST]).length, 1, `F's first failed open once on standard error; ${detail}`)
  assert.deepEqual(linesNaming(f.stdout, ['[media]', HOST]), [], 'and not on standard output')
})
