// flow:gpgs-restore-on-readiness (gpu-guard-split GPGS-C-103.1 to GPGS-C-103.4, with rw-009 to rw-012 for
// GPGS-C-006.2, GPGS-C-006.4, GPGS-C-006.6 and GPGS-C-103.5): the prompt-cache restore after the reload follows the
// engine's readiness change on the manual clock, with no polling interval. Expected to fail on today's guard, which
// polls every 500 ms (checks.md, Characterisation order).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { slotCacheKey } from './slot-cache'
import { GuardRig, loadVectors, rigInput } from './test/test-support/guard-rig'
import { settle } from './test/test-support/manual-clock'

interface RestoreWaitCase {
  id: string
  note: string
  input: {
    saved: string | null
    state_at_settle: 'running' | 'starting' | 'error'
    changes: Array<{ at_ms: number; to?: 'running' | 'error'; acquire?: boolean; saves?: boolean }>
    running_key: string
    restore: 'ok' | 'fails'
    model: string
  }
  expect: { restore_at_ms: number | null; ended_by: string; carried: boolean; warnings_naming: string[] }
}

const RESTORE_DEADLINE_MS = 130_000
const CASES = loadVectors<RestoreWaitCase>('gpgs_restore_wait')

function criteriaOf(note: string): string {
  return (note.match(/GPGS-C-\d{3}\.\d+/g) ?? []).join(' ')
}

for (const wait of CASES) {
  test(`${criteriaOf(wait.note)} restore wait ${wait.id}: ${wait.note}`, async (t) => {
    const rig = await GuardRig.build(t, { ...rigInput(), settings: { ...rigInput().settings, cache: true } })
    const model = rig.engine.current
    assert.ok(model)
    rig.http.restoreAnswer = wait.input.restore === 'fails' ? 'status:500' : 'ok'
    await rig.acquire('gateNode', { save: wait.input.saved === null ? 'fail' : 'ok' })
    rig.engine.nextStart({ settleAs: wait.input.state_at_settle })
    rig.fire(rig.guard.release('gateNode'))
    await settle()
    const settledAt = rig.engine.settledAt
    assert.notEqual(settledAt, null, 'the reload start settled')
    const restoresAt = () => rig.http.requests.filter((request) => request.url.includes('action=restore')).map((request) => request.atMs - (settledAt ?? 0))

    // The GPGS-C-006 cases are characterisation: today's guard polls, so they are read once its interval has passed.
    const isEngineering = /GPGS-C-103/.test(wait.note)
    const leaseTimers = () => rig.guard.holderList().length
    const assertWaitEnded = (why: string) => {
      assert.equal(rig.engine.stateSubscribers(), 0, `GPGS-C-103.4: ${why}: no readiness listener of the wait remains`)
      assert.equal(rig.clock.pendingTimers().length, leaseTimers(), `GPGS-C-103.4: ${why}: no timer of the wait remains (only the leases of holders)`)
    }
    for (const change of [...wait.input.changes].sort((a, b) => a.at_ms - b.at_ms)) {
      await rig.clock.advanceTo((settledAt ?? 0) + change.at_ms, settle)
      if (change.acquire) {
        rig.fire(rig.acquire('queue', { save: change.saves ? 'ok' : 'fail' }))
      } else if (change.to === 'running') {
        const running = wait.input.running_key === wait.input.saved ? model : { ...model, extraArgs: [...model.extraArgs, '--another-launch'] }
        rig.engine.becomes('running', { running })
      } else if (change.to === 'error') {
        rig.engine.becomes('error', { error: 'the engine exited while it loaded' })
      }
      await settle()
      if (isEngineering && change.to === 'error') assertWaitEnded('GPGS-C-103.2: the error state ended the wait at once')
    }
    if (!isEngineering) await rig.clock.advance(1_000, settle)
    if (wait.expect.ended_by === 'deadline') await rig.clock.advanceTo((settledAt ?? 0) + RESTORE_DEADLINE_MS + 1, settle)

    assert.deepEqual(restoresAt(), wait.expect.restore_at_ms === null ? [] : [wait.expect.restore_at_ms], 'restore requested at the running change, on the manual clock')
    assertWaitEnded('after the case')
    const namingWarnings = rig.warnings(wait.input.model).filter((line) => !line.includes('lease expiry'))
    assert.deepEqual(namingWarnings.map(() => wait.input.model), wait.expect.warnings_naming, 'warnings naming the model')

    if (wait.expect.carried) {
      const before = restoresAt().length
      rig.engine.nextStart({ settleAs: 'running' })
      rig.fire(rig.guard.release('queue'))
      await settle()
      const carried = rig.http.requests.filter((request) => request.url.includes('action=restore')).slice(before)
      assert.deepEqual(carried.map((request) => (request.body as { filename: string }).filename), [slotCacheKey(model)], 'the carried file is restored at the next release')
    }
  })
}

test('GPGS-C-103.1 GPGS-C-103.4 restore wait: no timer is armed while waiting for readiness other than the deadline', async (t) => {
  const rig = await GuardRig.build(t, { ...rigInput(), settings: { ...rigInput().settings, cache: true } })
  await rig.acquire('gateNode')
  rig.engine.nextStart({ settleAs: 'starting' })
  rig.fire(rig.guard.release('gateNode'))
  await settle()
  const delays = rig.clock.pendingTimers().map((timer) => timer.delayMs)
  assert.deepEqual(delays, [RESTORE_DEADLINE_MS], 'one deadline timer of 130 000 ms, no polling interval')
  assert.equal(rig.engine.stateSubscribers(), 1, 'the wait listens to the readiness change')
  assert.equal(rig.clock.pendingTimers()[0].keepsProcessAlive, false, 'the deadline does not keep the process alive')
  rig.engine.becomes('running')
  await settle()
  assert.equal(rig.clock.pendingTimers().length, 0)
  assert.equal(rig.engine.stateSubscribers(), 0)
})
