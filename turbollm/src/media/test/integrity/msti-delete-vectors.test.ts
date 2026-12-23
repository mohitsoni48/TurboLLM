// The `msti_delete_effect` vectors through the routes (MSTI-C-003, MSTI-C-103): each case drives its delete path on a
// fresh api-daemon and observes what the vector expects: the answer (or, for a path with no answer of its own, the
// item's read), the `media.deleted` notices, the read and the listing, whether the file is in place when the delete
// answers and after the orphan grace period, and whether a removal failure was logged. A pinned item is one a
// with-media export streams; an already deleted item was deleted the same way first, unobserved; a failing removal is
// the fault injector's `{fail: remove, nth: 1}`, disarmed before any sweep. The forwarded path is a delete sent through
// the Turbo Link façade for an item that link token registered.
//
// Run: TURBOLLM_CORE_PATH=<core> npx tsx --test --test-concurrency=1 src/media/test/integrity/msti-delete-vectors.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { type TestContext, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { GalleryClient } from '../../gallery/test/test-support/gallery-client'
import { lyingBombArchive, postImport } from '../characterisation/test-support/char-deletes'
import { ContractClient } from '../test-support/contract-client'
import { captureDaemonLog } from '../test-support/jobs-capture'
import { enableTurboLink, mintLinkToken } from '../test-support/store-access'
import { keepFewestRoutineRuns, RUNS_KEPT, routineRuns, runOrphanSweep, runRetentionSweep } from '../test-support/store-fixture'
import { NEGATIVE_WINDOW_MS } from './test-support/msti-attempt'
import { type ApiStoreWorld, bootApiStoreWorld, completedVideo } from './test-support/msti-api'
import { FIXTURE_FILES, largeImage } from './test-support/msti-fixtures'
import { hasStoredFile } from './test-support/store-probe'

const VECTORS = fileURLToPath(new URL('../../../../../specs/media-store-integrity/validation/vectors/', import.meta.url))
const LONG = { timeout: 300_000 }
const MIB = 1024 * 1024

type DeletePath = 'single' | 'gallery' | 'last_reference' | 'retention_sweep' | 'forwarded' | 'import_rollback' | 'api_video'

interface DeleteInput {
  path: DeletePath
  is_pinned: boolean
  is_already_deleted: boolean
  removal_fails: boolean
}

interface DeleteExpect {
  delete_answers: 'deleted'
  media_deleted_notices: number
  read_answers: 'deleted'
  listed: boolean
  file_when_answered: 'present' | 'gone'
  file_after_grace: 'gone' | 'kept_until_export_ends'
  removal_failure_logged: boolean
}

interface DeleteCase {
  id: string
  note: string
  input: DeleteInput
  expect: DeleteExpect
}

/** One prepared item and the delete step of its path; `act` answers whether the path answered deleted. */
interface Prepared {
  mediaId: string
  act(): Promise<boolean>
  /** A chat whose with-media export pins the item, for a pinned case. */
  exportChat?: string
}

const deleteCases = (JSON.parse(readFileSync(`${VECTORS}msti_delete_effect.json`, 'utf8')) as { cases: DeleteCase[] }).cases

async function readsDeleted(w: ApiStoreWorld, mediaId: string): Promise<boolean> {
  return (await w.daemon.client.mediaRead(mediaId)).body.deleted === true
}

/** A chat holding a large item first and then `mediaId`, so its with-media export is still streaming after 1 MiB. */
async function pinningChat(w: ApiStoreWorld, mediaId: string): Promise<string> {
  const chat = await w.fixture.chat('pinning export')
  await w.fixture.registerUnder(w.fixture.answer(chat), largeImage(1))
  await w.fixture.reply(chat, { mediaIds: [mediaId] })
  return chat
}

async function prepare(t: TestContext, w: ApiStoreWorld, input: DeleteInput): Promise<Prepared> {
  const owner = w.daemon.client
  const chatItem = async () => {
    const chat = await w.fixture.chat('C')
    const message = w.fixture.answer(chat)
    const item = await w.fixture.registerUnder(message, FIXTURE_FILES.image4096())
    return { chat, message, id: item.id }
  }
  switch (input.path) {
    case 'single':
    case 'gallery': {
      const { id } = await chatItem()
      const remove = async () => (await owner.deleteMedia(id)).body.deleted === true
      return { mediaId: id, act: remove, exportChat: input.is_pinned ? await pinningChat(w, id) : undefined }
    }
    case 'last_reference': {
      const { chat, message, id } = await chatItem()
      const other = w.fixture.answer(chat)
      if (!input.is_already_deleted) {
        return {
          mediaId: id,
          act: async () => {
            await w.fixture.deleteChat(chat)
            return readsDeleted(w, id)
          },
        }
      }
      await w.fixture.deleteMessage(message)
      return {
        mediaId: id,
        act: async () => {
          await w.fixture.deleteMessage(other)
          return readsDeleted(w, id)
        },
      }
    }
    case 'retention_sweep': {
      keepFewestRoutineRuns(w.daemon)
      const runs = routineRuns(w.daemon, RUNS_KEPT + 1)
      const item = await w.fixture.registerUnder(runs[0], FIXTURE_FILES.image4096())
      return {
        mediaId: item.id,
        act: async () => {
          await runRetentionSweep(w.daemon)
          return readsDeleted(w, item.id)
        },
      }
    }
    case 'forwarded': {
      const { token } = await mintLinkToken(w.daemon.origin, 'L1', ['media:generate'])
      const link = ContractClient.linkFacade(w.daemon.origin, token)
      const registered = await link.register(FIXTURE_FILES.image4096(), { origin: { kind: 'api', request: 'forwarded-delete' } })
      assert.equal(registered.status, 201, `the link token’s registration answered ${registered.status} ${JSON.stringify(registered.body).slice(0, 200)}`)
      return { mediaId: registered.body.id, act: async () => (await link.deleteMedia(registered.body.id)).body.deleted === true }
    }
    case 'import_rollback': {
      const firstAdded = w.events.waitFor((e) => e.event === 'media.added', 'the import’s first item', 600_000)
      const imported = postImport(w.daemon.origin, lyingBombArchive())
      const mediaId = String((await firstAdded).data.id)
      return { mediaId, act: async () => ((await imported).status === 413 ? readsDeleted(w, mediaId) : false) }
    }
    case 'api_video': {
      const ungranted = w.ungranted().client
      const video = await completedVideo(w, ungranted)
      const remove = async () => (await ungranted.delete(`/v1/videos/${video.videoId}`)).body.deleted === true
      t.diagnostic(`video ${video.videoId}`)
      return { mediaId: video.mediaId, act: remove, exportChat: input.is_pinned ? await pinningChat(w, video.mediaId) : undefined }
    }
  }
}

/** Starts the with-media export of `chat` and reads its first MiB; answers the rest of the read. */
async function streamingExport(w: ApiStoreWorld, chat: string): Promise<() => Promise<void>> {
  const gallery = GalleryClient.owner(w.daemon.origin)
  const address = await gallery.exportAddress(chat, { include_media: true, tz: 'UTC' })
  assert.equal(address.status, 200, `the export address answered ${address.status}`)
  const reader = ((await gallery.transferResponse(address.body.url)).body as ReadableStream<Uint8Array>).getReader()
  let received = 0
  while (received < MIB) {
    const next = await reader.read()
    if (next.done) assert.fail(`the export ended after ${received} bytes`)
    received += next.value.byteLength
  }
  return async () => {
    for (let next = await reader.read(); !next.done; next = await reader.read()) received += next.value.byteLength
  }
}

for (const entry of deleteCases) {
  const criteria = entry.note.match(/MSTI-C-\d{3}\.\d+/g)?.join(' ') ?? 'MSTI-C-003.1'
  test(`${criteria} msti_delete_effect ${entry.id} ${entry.note}`, LONG, async (t) => {
    const w = await bootApiStoreWorld(t, entry.id, entry.input.path === 'forwarded' ? { configure: enableTurboLink } : {})
    const item = await prepare(t, w, entry.input)
    if (entry.input.is_already_deleted) {
      if (entry.input.path !== 'last_reference') await item.act()
      await w.events.waitFor((e) => e.event === 'media.deleted' && e.data.id === item.mediaId, 'the first delete’s notice')
    }
    const finishExport = item.exportChat ? await streamingExport(w, item.exportChat) : null
    const mark = w.events.events.length
    const log = captureDaemonLog()
    t.after(() => log.restore())
    if (entry.input.removal_fails) w.faults.arm({ fail: 'remove', nth: 1 })
    const answered = await item.act()
    const fileWhenAnswered = hasStoredFile(w.daemon.dataDir, item.mediaId) ? 'present' : 'gone'
    await delay(NEGATIVE_WINDOW_MS)
    log.restore()
    w.faults.disarm()
    const notices = w.events.events.slice(mark).filter((e) => e.event === 'media.deleted' && e.data.id === item.mediaId).length
    const read = (await readsDeleted(w, item.mediaId)) ? 'deleted' : 'live'
    const listed = (await w.daemon.client.listAllPages()).flat().includes(item.mediaId)
    let fileAfterGrace: DeleteExpect['file_after_grace']
    await runOrphanSweep(w.daemon, 0)
    if (finishExport) {
      const keptDuringExport = hasStoredFile(w.daemon.dataDir, item.mediaId)
      await finishExport()
      await runOrphanSweep(w.daemon, 0)
      fileAfterGrace = keptDuringExport && !hasStoredFile(w.daemon.dataDir, item.mediaId) ? 'kept_until_export_ends' : 'gone'
    } else {
      fileAfterGrace = hasStoredFile(w.daemon.dataDir, item.mediaId) ? ('kept_until_export_ends' as const) : 'gone'
    }
    const failureLogged = log.lines.some((line) => line.includes(item.mediaId) && /EIO|i\/o error/i.test(line))
    assert.deepEqual(
      {
        delete_answers: answered ? 'deleted' : 'not deleted',
        media_deleted_notices: notices,
        read_answers: read,
        listed,
        file_when_answered: fileWhenAnswered,
        file_after_grace: fileAfterGrace,
        removal_failure_logged: failureLogged,
      },
      entry.expect,
    )
  })
}
