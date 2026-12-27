// flow:chef-telemetry-failures characterisation (CHEF-C-040, CHEF-C-041.4): telemetry keeps its best-effort outcomes
// for the expected failures (a folder that may not be written, a corrupt queued event, a missing file), and the
// worker's ingest, which runs outside the daemon, is unchanged by this feature. Passes on the base and after the change.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { captureDaemonLog } from '../../media/test/test-support/jobs-capture'
import { enqueue, readQueue } from '../../telemetry/queue'
import { flush } from '../../telemetry/uploader'
import { tmpDir } from '../../test-support/tmp'
import { queuedEvent } from './test-support/telemetry-events'

const BASE = 'be04395b'

describe('flow:chef-telemetry-failures (characterisation)', () => {
  it('CHEF-C-040.1 with the telemetry folder not writable, queueing and sending an event complete normally (nothing thrown, nothing queued)', async (t) => {
    const dir = tmpDir('chef-telemetry-')
    mkdirSync(join(dir, 'telemetry'), { recursive: true })
    chmodSync(join(dir, 'telemetry'), 0o500)
    t.after(() => chmodSync(join(dir, 'telemetry'), 0o700))
    assert.equal(enqueue(dir, queuedEvent()), false)
    await flush(dir, () => 'anon', async () => true)
    assert.deepEqual(readQueue(dir), [])
  })

  it('CHEF-C-040.2 a corrupt queued event file is removed and the other queued events are read', () => {
    const dir = tmpDir('chef-telemetry-')
    assert.equal(enqueue(dir, queuedEvent()), true)
    const queue = join(dir, 'telemetry', 'queue')
    writeFileSync(join(queue, '0000-corrupt.json'), '{"schema": 1, "event": ')
    const read = readQueue(dir)
    assert.equal(read.length, 1)
    assert.ok(!read.some((q) => q.file === '0000-corrupt.json'))
    assert.equal(readQueue(dir).length, 1, 'the corrupt file is gone')
  })

  it('CHEF-C-041.4 a missing telemetry file read as empty writes no log line', () => {
    const dir = tmpDir('chef-telemetry-')
    const log = captureDaemonLog()
    let read: unknown
    try {
      read = readQueue(join(dir, 'absent'))
    } finally {
      log.restore()
    }
    assert.deepEqual(read, [])
    assert.deepEqual(log.lines, [])
  })

  it("CHEF-C-040.3 CHEF-C-040.4 the worker ingest's source is unchanged by this feature, so its failed store, forward and quarantine answer as today", () => {
    const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
    const atBase = execFileSync('git', ['show', `${BASE}:turbollm/src/telemetry/ingest.ts`], { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
    const now = readFileSync(new URL('../../telemetry/ingest.ts', import.meta.url), 'utf8')
    assert.equal(now, atBase)
  })
})
