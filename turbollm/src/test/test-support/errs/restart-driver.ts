// The restart driver of flow:errs-engine-restart-fails (checks.md): the Engines card's Restart (`POST
// /api/v1/engine/restart`) with the chat model running and the engine's next start scripted to fail with
// `errs forced start failure` after 2 s. Real routes, a real Manager and ModelRouter and a stand-in llama-server
// (POSIX shell wrapper, so its tests skip on Windows); lines come from the one shared daemon log capture. The Engines
// card's test hooks are not in the web code yet (checks.md, Feasibility), so the failed-load state is read from the
// engine's status.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Hono } from 'hono'
import { registerApi } from '../../../api/routes'
import { ChatTurns } from '../../../chat/chat-turns'
import type { Deps } from '../../../deps'
import { captureDaemonLog } from '../../../media/test/test-support/jobs-capture'
import { realEngineSetUp } from '../../../test-support/stand-in-engine'
import { writeFileAtomicSync } from '../../../util/atomic-write'

export const skipOnWindows = process.platform === 'win32' && 'uses a POSIX shell wrapper as the fake engine binary'
export const START_FAILURE = 'errs forced start failure'

export async function restartThatFails(t: { after: (fn: () => unknown) => void }) {
  const h = await realEngineSetUp(t)
  const app = new Hono()
  registerApi(app, {
    version: 'test', store: h.store, registry: h.registry, scanner: h.scanner, manager: h.manager, modelRouter: h.modelRouter,
    bench: { isRunning: () => false, cancel: () => {}, waitIdle: () => Promise.resolve() }, chatTurns: new ChatTurns(),
  } as unknown as Deps)
  const post = async (path: string, body: unknown = {}) => app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const until = async (ok: () => boolean, what: string, deadlineMs: number) => {
    const started = Date.now()
    while (!ok()) {
      if (Date.now() - started > deadlineMs) assert.fail(`${what} within ${deadlineMs} ms: state ${h.manager.status().state}`)
      await new Promise((r) => setTimeout(r, 20))
    }
  }
  assert.equal((await post('/api/v1/engine/start', { modelKey: h.userModel.key })).status, 202)
  await until(() => h.manager.status().state === 'running', 'the chat model running', 10_000)
  // The engine's next start: 2 s, then it fails with the forced message.
  const engineScript = join(dirname(h.registry.active()?.binPath ?? ''), 'fake-engine.js')
  const working = readFileSync(engineScript, 'utf8')
  writeFileAtomicSync(engineScript, `setTimeout(() => { console.error(${JSON.stringify(START_FAILURE)}); process.exit(1) }, 2000)\n`)
  t.after(() => writeFileAtomicSync(engineScript, working))
  const capture = captureDaemonLog()
  try {
    const answer = await post('/api/v1/engine/restart')
    const answeredAt = Date.now()
    await until(() => h.manager.status().state === 'error', 'the engine in its error state', 30_000)
    const failedAt = Date.now()
    await until(() => capture.lines.some((line) => line.includes('engine restart failed')), 'the restart failure line', 5000).catch(() => undefined)
    return { answer, answeredAt, failedAt, status: h.manager.status(), capture }
  } finally {
    capture.restore()
  }
}

