// The busy refusals' attachment rule (RTMD-C-005.11, RTMD-C-103): the send's persist step saves the turn's images
// before the busy check, so a send refused 409 generation_in_flight or 409 compaction_in_progress leaves its image
// saved, as on the base commit, while the chat stays unchanged (RTMD-C-005.10). flow:rtmd-refused-send-stores-nothing
// skips the busy refusals' files; this pins them. Behaviour the refactor keeps: passes on the base commit.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { Fixtures, PNG_1X1 } from './test-support/fixtures'
import { HOST, RtmdDaemon } from './test-support/rtmd-daemon'

/** PNG_1X1 with `marker` after its end: an image no earlier send stored (files are named by their bytes). */
function distinctImage(marker: string): { dataUrl: string; file: string } {
  const bytes = Buffer.concat([Buffer.from(PNG_1X1.slice(PNG_1X1.indexOf(',') + 1), 'base64'), Buffer.from(marker)])
  return { dataUrl: `data:image/png;base64,${bytes.toString('base64')}`, file: `${createHash('sha256').update(bytes).digest('hex')}.png` }
}

test('RTMD-C-005.11 RTMD-C-005.10 busy refusals: an image sent to a busy chat is refused 409, stays saved in the attachment store, and the chat is unchanged', async (t) => {
  const rtmd = await RtmdDaemon.boot(t)
  const fx = new Fixtures(rtmd)
  // Long enough to compact (the compaction_in_progress refusal).
  const convId = await fx.longChat()
  const busyWith: { code: string; hold: () => Promise<() => Promise<void>> }[] = [
    { code: 'generation_in_flight', hold: async () => {
      const paused = await fx.pausedTurn(convId, 'busy-turn')
      return () => paused.release()
    } },
    { code: 'compaction_in_progress', hold: () => fx.pausedCompaction(convId, 'busy-compaction') },
  ]
  for (const { code, hold } of busyWith) {
    const image = distinctImage(code)
    const release = await hold()
    const chatBefore = fx.storeView(convId)
    const filesBefore = fx.attachmentFiles()
    const res = await rtmd.call(HOST, `/api/v1/conversations/${convId}/messages`, { method: 'POST', body: { content: 'A question', images: [image.dataUrl] } })
    const refusal = (await res.json()) as { error?: { code?: string } }
    assert.deepEqual([res.status, refusal.error?.code], [409, code], JSON.stringify(refusal))
    assert.deepEqual(fx.attachmentFiles(), [...filesBefore, image.file].sort(), `${code}: the image saved before the busy check is not in the attachment store`)
    assert.deepEqual(fx.storeView(convId), chatBefore, `${code} changed the chat`)
    await release()
  }
})
