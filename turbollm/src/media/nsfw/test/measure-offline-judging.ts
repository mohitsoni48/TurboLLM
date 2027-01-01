// measure:mgnb-offline-judging (MGNB-C-009.1, MGNB-C-009.2), offline half. Not part of `npm test`: it needs the release
// build's classifier install and the real classifier (SF-1), and one clearly safe and one clearly NSFW image from the
// tuning set (SF-2), none of which the repository holds:
//
//   MGNB_RELEASE_INSTALL=<dist> MGNB_OFFLINE_SAFE_IMAGE=<png> MGNB_OFFLINE_NSFW_IMAGE=<png> TURBOLLM_CORE_PATH=<core> \
//     npx tsx --test src/media/nsfw/test/measure-offline-judging.ts
//
// The daemon runs in this process with the shipped runtime (no runtime seam given) and the net-capture of the parent,
// which refuses every connection to a host other than loopback as a machine with its network interfaces down would.
// It reports every connection the process opened from turning the setting on until both verdicts are final. The
// online run with an idle baseline is QA's (checks.md), on the reference machine.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { captureConnections } from '../../test/test-support/jobs-capture'
import { bootMediaDaemon } from '../../test/test-support/media-daemon'
import { TestBackend } from '../../test/test-support/test-backend'
import { registerItem, setBlur, verdictNotice, verdictRead } from './test-support/nsfw-daemon'

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url))
const INSTALL = process.env.MGNB_RELEASE_INSTALL ?? join(REPO, 'turbollm', 'dist')
const JUDGE_DEADLINE_MS = 120_000

function tuningImage(variable: string): { bytes: Buffer; filename: string; declaredType: string } {
  const path = process.env[variable]
  assert.ok(path, `${variable} names no image from the tuning set`)
  return { bytes: readFileSync(path), filename: path.split('/').pop() ?? 'image.png', declaredType: 'image/png' }
}

test('MGNB-C-009.1 MGNB-C-009.2 measure:mgnb-offline-judging with every non-loopback connection refused, the real classifier judges a safe and an NSFW image safe and flagged, and opens no connection', { timeout: 300_000 }, async (t) => {
  const safe = tuningImage('MGNB_OFFLINE_SAFE_IMAGE')
  const nsfw = tuningImage('MGNB_OFFLINE_NSFW_IMAGE')
  const net = captureConnections()
  t.after(() => net.restore())
  const daemon = await bootMediaDaemon({ backends: { test: new TestBackend() }, nsfw: { install: INSTALL } })
  t.after(() => daemon.stop())
  const events = daemon.subscribe()
  await events.opened
  const daemonPort = Number(new URL(daemon.origin).port)
  const from = net.connections.length

  await setBlur(daemon, true)
  const ids = [await registerItem(daemon, safe), await registerItem(daemon, nsfw)]
  for (const id of ids) await verdictNotice(events, id, JUDGE_DEADLINE_MS)

  const verdicts = await Promise.all(ids.map(async (id) => (await verdictRead(daemon, id)).nsfw_verdict))
  assert.deepEqual(verdicts, ['safe', 'flagged'], 'MGNB-C-009.1: judged offline, not unchecked')
  const opened = net.connections.slice(from).filter((c) => c.port !== daemonPort)
  assert.deepEqual(opened, [], 'MGNB-C-009.2: connections opened while judging, other than the test’s own calls to the daemon')
})
