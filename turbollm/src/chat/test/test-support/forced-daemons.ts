// Daemons for the forced-send registry checks that need more than the chat rig gives (CHEF-C-053.2, CHEF-C-053.3): a
// media test daemon with the parent's test-backend and no chat model (a forced `/image` send never asks the model),
// restarted with the daemon's real stop, and two daemons in one process booted from copies of one data folder, so they
// hold the same chat ID and a forced send with one client key names the same request key on both. Stopped in
// `t.after`.
import assert from 'node:assert/strict'
import { cpSync } from 'node:fs'
import type { TestContext } from 'node:test'
import { bootOnDataDir, restartMediaDaemon } from '../../../media/test/test-support/forward-restart'
import { bootMediaDaemon, type MediaDaemon } from '../../../media/test/test-support/media-daemon'
import { TestBackend } from '../../../media/test/test-support/test-backend'
import { tmpDir } from '../../../test-support/tmp'
import { type AcceptedForcedSend, acceptedForcedSend } from '../../media/test/test-support/forced-send'
import { ChatTurn } from '../../media/test/test-support/chat-turn'

export interface ForcedDaemon {
  daemon: MediaDaemon
  backend: TestBackend
}

/** A media daemon on its own test-backend, stopped when the test ends. */
export async function bootForcedDaemon(t: TestContext): Promise<ForcedDaemon> {
  const backend = new TestBackend()
  const daemon = await bootMediaDaemon({ backends: { test: backend } })
  const held: ForcedDaemon = { daemon, backend }
  t.after(() => held.daemon.stop())
  return held
}

/** Stops the daemon with its real stop and boots it again on the same data folder and seams. */
export async function restartForcedDaemon(held: ForcedDaemon): Promise<void> {
  held.daemon = await restartMediaDaemon(held.daemon)
}

/** `POST /api/v1/conversations`; the new chat's ID. */
export async function newChat(daemon: MediaDaemon): Promise<string> {
  const res = await fetch(`${daemon.origin}/api/v1/conversations`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'chef forced' }), signal: AbortSignal.timeout(10_000) })
  assert.equal(res.status, 201, `creating a chat answered ${res.status}`)
  return ((await res.json()) as { id: string }).id
}

/** A send to `conv` on `daemon` as the owner. */
export function sendTo(daemon: MediaDaemon, conv: string, body: Record<string, unknown>): ChatTurn {
  return ChatTurn.post(daemon.origin, `/api/v1/conversations/${encodeURIComponent(conv)}/messages`, body)
}

export function sendForcedTo(daemon: MediaDaemon, conv: string, body: Record<string, unknown>): Promise<AcceptedForcedSend> {
  return acceptedForcedSend(sendTo(daemon, conv, body))
}

/** Two daemons in one process, each on its own test-backend and data folder, both holding chat `conv`. */
export async function twinDaemons(t: TestContext): Promise<{ one: ForcedDaemon; two: ForcedDaemon; conv: string }> {
  const first = await bootMediaDaemon({ backends: { test: new TestBackend() } })
  const conv = await newChat(first)
  await first.stop()
  const copy = tmpDir('tllm-chef-twin-')
  cpSync(first.dataDir, copy, { recursive: true })
  const twin = async (dataDir: string): Promise<ForcedDaemon> => {
    const backend = new TestBackend()
    const daemon = await bootOnDataDir(dataDir, { ...first.seam.media, backends: { test: backend } })
    t.after(() => daemon.stop())
    return { daemon, backend }
  }
  return { one: await twin(first.dataDir), two: await twin(copy), conv }
}
