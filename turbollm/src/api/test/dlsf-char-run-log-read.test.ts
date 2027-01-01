// Characterisation of the run log read, GET /api/v1/bench/log (downloads-safety DLSF-C-030, contract:dlsf-run-log-address
// and flow:dlsf-run-log-save take its answer as `expected`): the name and bytes a saved run log must equal, and the
// refusal with no log. It passes on the baseline build and after the run log address lands (plan section 5.7 moves
// the body into runLogAnswer unchanged). The owner calls it on loopback of a real test daemon.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bootTestDaemon } from '../../test-support/test-daemon'
import { dlsfString } from './test-support/dlsf-spec'
import { FINISHED_RUN_LOG, FINISHED_RUN_LOG_NAME, recordFinishedRunLog } from './test-support/run-log-fixture'

const RUN_LOG_READ = '/api/v1/bench/log'

async function bootDaemon(t: { after(fn: () => Promise<void>): void }) {
  const daemon = await bootTestDaemon()
  t.after(() => daemon.stop())
  return daemon
}

test('DLSF-C-030.1 characterisation: the run log read answers the finished run log as an attachment named autotune-<model>-<yyyy-MM-dd>.json', async (t) => {
  const daemon = await bootDaemon(t)
  recordFinishedRunLog(daemon.deps.bench)

  const res = await fetch(`${daemon.origin}${RUN_LOG_READ}`)

  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-disposition'), `attachment; filename="${FINISHED_RUN_LOG_NAME}"`)
  assert.match(res.headers.get('content-type') ?? '', /^application\/json/)
  assert.deepEqual(await res.json(), FINISHED_RUN_LOG)
})

test('DLSF-C-030.2 characterisation: with no run log the run log read answers 404 no_bench_log with string:dlsf.error.no_bench_log', async (t) => {
  const daemon = await bootDaemon(t)

  const res = await fetch(`${daemon.origin}${RUN_LOG_READ}`)

  assert.equal(res.status, 404)
  assert.equal(res.headers.get('content-disposition'), null, 'no file is named')
  assert.deepEqual(await res.json(), { error: { code: 'no_bench_log', message: dlsfString('dlsf.error.no_bench_log') } })
})
