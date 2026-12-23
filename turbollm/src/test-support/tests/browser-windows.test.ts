// A browser a test starts must open no window by default, the daemon's own included.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { spawnTethered } from '../../util/tether'
import { hideDaemonBrowserWindows, windowArgs } from './browser-windows'

/** The arguments a child started the way the launcher starts a browser really got. */
async function argumentsReceived(...args: string[]): Promise<string[]> {
  const script = 'process.stdout.write(JSON.stringify(process.argv.slice(1)))'
  const child = spawnTethered(process.execPath, ['-e', script, '--', ...args], { stdio: ['ignore', 'pipe', 'inherit'] }, { kind: 'chrome' })
  let out = ''
  child.stdout!.on('data', (chunk) => { out += chunk })
  await once(child, 'close')
  return JSON.parse(out)
}

test('a controlled browser started by the daemon gets the no-window argument, and only a controlled browser does', async () => {
  hideDaemonBrowserWindows()
  assert.deepEqual(await argumentsReceived('--remote-debugging-pipe'), ['--remote-debugging-pipe', ...windowArgs()])
  assert.deepEqual(await argumentsReceived('--other'), ['--other'])
})
