// flow:rtmd-startup-reconcile (RTMD-C-001.8): the chat startup reconcile marks a dead process's empty unfinished replies
// as stopped, logs it once with the count, and does nothing on the next start. Behaviour the refactor keeps: passes on
// the base commit.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { bootDaemon, type BootedDaemon } from '../../boot'
import { ConfigStore } from '../../config/config'
import { captureDaemonLog } from '../../media/test/test-support/jobs-capture'
import { holdTelemetryOff, INERT_BOOT_OPTIONS, markRunning, writeTestDataDir } from '../../test-support/test-daemon'
import { stopDaemonTicks } from '../../util/daemon-ticks'

const RECONCILE_LINE = '[chat] marked 2 replies cut off by the last daemon exit as stopped'

/** Boots a daemon on `dataDir` and returns it with its stop. */
async function bootOn(dataDir: string): Promise<{ daemon: BootedDaemon; stop: () => Promise<void> }> {
  const releaseTelemetry = holdTelemetryOff()
  const releaseDataDir = markRunning(dataDir)
  const daemon = await bootDaemon({ store: ConfigStore.load(join(dataDir, 'config.json')), ...INERT_BOOT_OPTIONS })
  return {
    daemon,
    async stop() {
      await daemon.close()
      stopDaemonTicks()
      releaseDataDir()
      releaseTelemetry()
    },
  }
}

test('RTMD-C-001.8 flow:rtmd-startup-reconcile: a start marks both empty unfinished replies stopped and logs one line with the count 2; the next start logs nothing and changes nothing', async (t) => {
  const dataDir = writeTestDataDir()
  const first = await bootOn(dataDir)
  const { db } = first.daemon.deps
  const conv = db.createConversation({ title: 'Cut off' })
  db.addMessage(conv.id, 'user', 'Count to six')
  const replies = [db.addMessage(conv.id, 'assistant', '', { stats: { aborted: false } }), db.addMessage(conv.id, 'assistant', '', { stats: { aborted: false } })]
  await first.stop()

  const capture = captureDaemonLog()
  t.after(() => capture.restore())
  const second = await bootOn(dataDir)
  const read = (second.daemon.deps.db.getMessages(conv.id) ?? []).filter((m) => replies.some((r) => r.id === m.id))
  assert.deepEqual(read.map((m) => m.stats), [{ aborted: true }, { aborted: true }])
  assert.deepEqual(capture.lines.filter((line) => line.includes('cut off by the last daemon exit')), [RECONCILE_LINE])
  const afterSecond = JSON.stringify(second.daemon.deps.db.getMessages(conv.id))
  await second.stop()

  const linesBefore = capture.lines.length
  const third = await bootOn(dataDir)
  t.after(() => third.stop())
  assert.deepEqual(capture.lines.slice(linesBefore).filter((line) => line.includes('cut off by the last daemon exit')), [])
  assert.equal(JSON.stringify(third.daemon.deps.db.getMessages(conv.id)), afterSecond)
})
