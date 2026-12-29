// A reload that meets an engine still stopping waits for the stop to end (review of #447, point 7). It used to be
// refused as busy and started again at once, a loop of microtasks the engine's exit never got to run in.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BusyError, type StartOpts } from './manager'
import { GuardRig, rigInput } from './test/test-support/guard-rig'
import { settle } from './test/test-support/manual-clock'

test('a reload that meets a stopping engine starts once the engine has stopped', async (t) => {
  const rig = await GuardRig.build(t, rigInput())
  await rig.acquire('gateNode')
  const manager = rig.engine.manager as unknown as { start(opts: StartOpts, ...rest: unknown[]): Promise<void> }
  const real = manager.start
  let busy = 0
  manager.start = async (opts, ...rest) => {
    if (rig.engine.state !== 'stopping') return real(opts, ...rest)
    // The manager's own refusal while it stops; bounded so that the old loop fails the test instead of hanging it.
    busy++
    if (busy > 20) throw new Error('the reload was started again and again while the engine stopped')
    throw new BusyError()
  }
  rig.engine.becomes('stopping')

  rig.fire(rig.guard.release('gateNode'))
  await settle()
  assert.equal(busy, 0, 'nothing is started while the engine stops')
  assert.equal(rig.engine.starts.length, 0)

  rig.engine.becomes('stopped')
  await settle()
  assert.equal(rig.engine.starts.length, 1)
  assert.equal(rig.engine.state, 'running')
})
