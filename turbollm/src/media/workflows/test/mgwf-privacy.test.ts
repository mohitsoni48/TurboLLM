// What an imported file may cause and leave behind: no request to an address inside it, and its contents in no log
// line or telemetry payload while private storage holds them (MGWF-C-030.2, MGWF-C-071.1; checks.md
// contract:mgwf-imported-addresses-not-requested, inspect:mgwf-file-privacy).
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { captureConnections, captureDaemonLog, captureTelemetry } from '../../test/test-support/jobs-capture'
import { bootWorld, graphBytes, importSaved, submitToStub } from './test-support/is-workflow-jobs'

const T2I = 'text_to_image' as const
const MARKED_FILE = 't2i-addresses-and-marker.json'
const MARKER = 'MGWF-MARKER-4c1e'
const ADDRESS_HOSTS = ['elsewhere.mgwf.test', 'tracker.mgwf.test']

test('MGWF-C-030.2 importing, saving, rechecking and running a workflow whose file names web addresses opens no connection to those addresses', async (t) => {
  const net = captureConnections()
  t.after(() => net.restore())
  const w = await bootWorld(t)
  assert.ok(ADDRESS_HOSTS.every((host) => graphBytes(MARKED_FILE).toString('utf8').includes(host)), 'precondition: the file names both addresses')
  const saved = await importSaved(w, graphBytes(MARKED_FILE), { mode: T2I, name: 'Addresses' })
  const recheck = await w.workflows.recheck()
  assert.ok(recheck.status < 300, `the recheck answered ${recheck.status} ${JSON.stringify(recheck.body).slice(0, 200)}`)
  await submitToStub(w, { mode: T2I, prompt: 'fox', workflow_id: saved.id })
  const toAddresses = net.connections.filter((c) => ADDRESS_HOSTS.some((host) => c.host.includes(host)))
  assert.deepEqual(toAddresses, [], 'no connection to an address found inside the file')
  const daemonPort = Number(new URL(w.daemon.origin).port)
  const elsewhere = net.connections.filter((c) => !(['127.0.0.1', 'localhost'].includes(c.host) && [w.stub.port, daemonPort].includes(c.port)))
  assert.deepEqual(elsewhere, [], 'the only outbound connections are to comfy-stub')
})

/** Every file under a folder, recursively, as text. */
function filesUnder(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8'))
}

test('MGWF-C-071.1 the marker inside an imported file appears in no daemon log line and no telemetry payload while private storage holds it, and the log has one line per import, save and job naming the workflow, mode and version', async (t) => {
  const w = await bootWorld(t)
  const telemetry = w.daemon.deps.telemetry
  assert.ok(telemetry, 'the daemon has a telemetry emitter')
  const telemetryCalls = captureTelemetry(telemetry)
  t.after(() => telemetryCalls.restore())
  const log = captureDaemonLog()
  t.after(() => log.restore())

  const imported = await w.workflows.importFile(graphBytes(MARKED_FILE), `${MARKER}.json`)
  assert.equal(imported.status, 200, `the import answered ${imported.status} ${JSON.stringify(imported.body).slice(0, 300)}`)
  const linesAfterImport = log.lines.length
  const saved = await w.workflows.saveImport(imported.body.importId, { mode: T2I, name: 'Marked', mapping: imported.body.proposals[T2I] })
  assert.equal(saved.status, 200, `the save answered ${saved.status} ${JSON.stringify(saved.body).slice(0, 300)}`)
  const edited = await w.workflows.edit(saved.body.id, { name: 'Marked again' })
  assert.equal(edited.status, 200, `the edit answered ${edited.status}`)
  await submitToStub(w, { mode: T2I, prompt: 'fox', workflow_id: saved.body.id })
  log.restore()
  telemetryCalls.restore()

  const stored = filesUnder(join(w.daemon.dataDir, 'media', 'workflows'))
  assert.ok(stored.some((text) => text.includes(MARKER)), 'positive control: private workflow storage holds the marker')
  assert.deepEqual(log.lines.filter((line) => line.includes(MARKER)), [], 'no daemon log line carries the marker')
  for (const call of telemetryCalls.calls) {
    assert.ok(!JSON.stringify(call.args).includes(MARKER), `telemetry ${call.method} carries the marker`)
  }

  assert.ok(log.lines.slice(0, linesAfterImport).some((line) => /import/i.test(line) && line.includes(imported.body.importId)), 'a log line for the import naming its import ID')
  const naming = log.lines.filter((line) => line.includes(saved.body.id))
  assert.ok(naming.length >= 3, `one line each for the save, the edit and the job naming ${saved.body.id}: ${JSON.stringify(naming)}`)
  for (const line of naming) {
    assert.ok(line.includes(T2I), `the line names the mode: ${line}`)
    assert.match(line, /version\D{0,3}[12]\b/i, `the line names the version: ${line}`)
  }
})
