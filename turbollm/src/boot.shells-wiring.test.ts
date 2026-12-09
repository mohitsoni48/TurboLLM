// How bootDaemon (boot.ts) wires the Code shell catalog and the WSL leftovers release (GitHub #52 item 4, D2-2),
// on a real test daemon. The catalog's behaviour is code/shells/catalog.test.ts's, the release's
// code/shells/wsl-reaper.test.ts's.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ShellCatalog } from './code/shells/catalog'
import { _setWslRunner, registerWslGroup, scopePrefix } from './code/shells/wsl-reaper'
import { bootTestDaemon } from './test-support/test-daemon'

test('the daemon has one shell catalog, and boot runs no detection', async () => {
  const d = await bootTestDaemon()
  try {
    assert.ok(d.deps.shells instanceof ShellCatalog)
    assert.equal(d.deps.shells.cachedLabel('git-bash'), undefined, 'nothing was detected at boot')
  } finally {
    await d.stop()
  }
})

test('stopping the daemon releases what WSL commands left running', async (t) => {
  const calls: string[][] = []
  _setWslRunner(async (args) => {
    calls.push(args)
  })
  t.after(() => _setWslRunner(null))
  const d = await bootTestDaemon()
  registerWslGroup('code-session:boot-wiring', 'Arch')
  await d.stop()
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].slice(0, 2), ['-d', 'Arch'])
  assert.ok((calls[0].at(-1) ?? '').includes(scopePrefix('code-session:boot-wiring')))
})
