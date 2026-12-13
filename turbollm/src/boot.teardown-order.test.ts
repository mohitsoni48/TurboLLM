// Source-level guard for the steps of the daemon's one teardown (boot.ts close) that boot.teardown-wiring.test.ts
// cannot watch on a real daemon: they are module functions, not methods it can spy on (chatTurns.abortAll,
// chatTurns.turnsEnded, stopTethered), and an idle test daemon has no chat reply running for them to act on.
//
// Both of the daemon's teardowns run close(): a restart (Settings → Restart daemon, an app update) and the signal
// shutdown (Ctrl+C, `turbollm --stop`, the desktop app's Quit on Linux and macOS). Every running chat reply is stopped
// first (chat-turns.ts abortAll): left to the engine's exit, a reply cut off this way was saved as a
// finished one (`aborted: false`); stopped first, it is saved as stopped with its text while the store is open, as
// after Stop. The store then closes only once those turns have ended (chat-turns.ts turnsEnded, waited for beside
// the engine's shutdown, up to 3 s): a turn running a tool call ends only when the call does, and the store closed
// before it had saved. The stop path itself is chat-routes.stop.test.ts's, the wait chat-routes.detached.test.ts's.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bootBody } from './test-support/daemon-source'

const TEARDOWN = (() => {
  const body = bootBody()
  const start = body.indexOf('function close({')
  assert.ok(start >= 0, 'bootDaemon defines close()')
  return body.slice(start, body.indexOf('\n}\n', start) + 2)
})()

test('the teardown stops every running chat reply before anything else, the engine\'s shutdown included', () => {
  assert.match(TEARDOWN, /^function close\([^\n]*\{\n\s*chatTurns\.abortAll\(\)\n/)
})

// PG-3: a spoken turn stopped by abortAll unwinds later and may queue its transcript job then. The queue is stopped
// on the very next line, so that late job is never queued, started or written, and before the store closes.
test('the teardown stops the voice transcript queue right after the chat replies, before the store closes', () => {
  assert.match(TEARDOWN, /^function close\([^\n]*\{\n\s*chatTurns\.abortAll\(\)\n\s*deps\.transcripts\?\.stopAll\(\)\n/)
  assert.ok(TEARDOWN.indexOf('deps.transcripts?.stopAll()') < TEARDOWN.indexOf('db.close()'))
})

test('the teardown waits for the stopped chat turns and the tethered children beside the engine, and closes the store only then', () => {
  assert.match(TEARDOWN, /const stopping: Promise<unknown>\[\] = \[[^\]]*\bmanager\.shutdown\(\)[^\]]*\bstopTethered\(\)[^\]]*\bchatTurns\.turnsEnded\(\)[^\]]*\]/)
  const waited = TEARDOWN.indexOf('void Promise.all(stopping).finally(')
  assert.ok(waited > 0 && waited < TEARDOWN.indexOf('db.close()'), 'the store closes in the wait\'s finally')
})

// OR-4: title and memory work held during a voice run waits on timers in the chat's side-work queue. The teardown
// drops it beside the stopped replies, so a held call never starts against an engine that is going away or a store
// that has closed.
test('the teardown drops the held title and memory work, before the store closes', () => {
  const dropped = TEARDOWN.indexOf('chatTurns.disposeSideWork()')
  assert.ok(dropped > 0, 'close() calls chatTurns.disposeSideWork()')
  assert.ok(dropped < TEARDOWN.indexOf('db.close()'))
})

// The engines' start listeners are process-wide (Manager.addStartListener): one left behind by a closed daemon would
// still run before every engine start of the next daemon in the same process (a restart keeper, a test run).
test('the teardown removes the start listener that lets whisper give the GPU back', () => {
  assert.ok(TEARDOWN.includes('stopReleasingGpuOnEngineStart()'), 'close() removes the GPU-release start listener')
})
