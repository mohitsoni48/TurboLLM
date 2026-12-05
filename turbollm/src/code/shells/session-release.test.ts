import assert from 'node:assert/strict'
import { test } from 'node:test'
import { releaseSessionProcesses, sessionScope } from './session-release'
import { _setWslRunner, registerWslGroup, wslReleaseArgs } from './wsl-reaper'

const TOKEN = '0123456789abcdef'

function recordWslCalls(t: { after(fn: () => void): void }, answer: () => Promise<void> = async () => {}): string[][] {
  const calls: string[][] = []
  _setWslRunner(async (args) => {
    calls.push(args)
    await answer()
  })
  t.after(() => _setWslRunner(null))
  return calls
}

test("a session's scope is the one its bash commands are held under", () => {
  assert.equal(sessionScope('s1'), 'code-session:s1')
})

test("releasing a session ends what its WSL commands left running, once", async (t) => {
  const calls = recordWslCalls(t)
  registerWslGroup(sessionScope('s1'), 'Arch', TOKEN)
  await releaseSessionProcesses('s1')
  assert.deepEqual(calls, [wslReleaseArgs('Arch', [TOKEN])])
  await releaseSessionProcesses('s1')
  assert.equal(calls.length, 1, 'the scope was forgotten after its release')
})

test('a failing wsl.exe call does not make the release fail', async (t) => {
  recordWslCalls(t, () => Promise.reject(new Error('wsl.exe missing')))
  registerWslGroup(sessionScope('s2'), 'Arch', TOKEN)
  await releaseSessionProcesses('s2')
})

test('a session that never ran a WSL command calls no wsl.exe', async (t) => {
  const calls = recordWslCalls(t)
  await releaseSessionProcesses('s3')
  assert.equal(calls.length, 0)
})
