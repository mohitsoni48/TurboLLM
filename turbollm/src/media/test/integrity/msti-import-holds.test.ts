// media-store-integrity: an import's registration whose record write fails leaves no in-memory hold (MSTI-C-002.13,
// MSTI-C-108). inspect:msti-import-no-hold-left (checks.md), observed through the hold probe (store-probe.ts), as the
// owner accepted: the hold has no reader outside the store's last-reference step, so it has no user-visible effect.
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 src/media/test/integrity/msti-import-holds.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { GalleryClient } from '../../gallery/test/test-support/gallery-client'
import { galleryFixture } from '../../gallery/test/test-support/gallery-fixtures'
import { NEGATIVE_WINDOW_MS } from './test-support/msti-attempt'
import { addedSince, bootMstiWorld } from './test-support/msti-world'
import { deferredHolds } from './test-support/store-probe'

const LONG = { timeout: 180_000 }

for (const nth of [1, 2] as const) {
  test(`MSTI-C-002.13 inspect:msti-import-no-hold-left ${nth === 1 ? '' : 'variant nth 2: '}an import entry whose record write ${nth} fails leaves no deferred hold and no item`, LONG, async (t) => {
    const w = await bootMstiWorld(t, 'MSTI-C-002.13')
    const before = deferredHolds(w.daemon)
    const mark = w.events.events.length
    const since = w.faults.arm({ fail: 'record_write', nth })
    const answer = await GalleryClient.owner(w.daemon.origin).importFile(galleryFixture('export-three.turbollm-chat.zip'), { contentType: 'application/zip' })
    t.diagnostic(`the import answered ${answer.status}`)
    const [failed] = w.faults.fired('record_write', 'failed', `the first entry’s record write ${nth}`, since)
    const f = String(failed?.mediaId)
    assert.ok(failed?.mediaId, `the fault log names the failed entry’s media ID: ${w.faults.describeLog()}`)
    const after = deferredHolds(w.daemon)
    assert.deepEqual(after.filter((id) => !before.includes(id)), [], `the hold probe holds no ID it did not hold before (F = ${f})`)
    await delay(NEGATIVE_WINDOW_MS)
    assert.equal(addedSince(w.events, mark).includes(f), false, 'no media.added names F')
    const read = await w.daemon.client.mediaRead(f)
    assert.ok(read.status !== 200 || read.body.deleted === true, `no media read returns F: ${read.status}`)
  })
}
