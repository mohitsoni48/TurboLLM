// TSUP-C-012.2 characterisation (contract:tsup-import-unheld): an archive import on a daemon booted with no import
// hold, as it answers and stores today. Committed before the hold is added to the import; it must pass before and
// after that change, so the hold's no-op default runs the import exactly as before.
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { captureDaemonLog } from '../../test/test-support/jobs-capture'
import { bootMediaDaemon, type MediaDaemon } from '../../test/test-support/media-daemon'
import { sha256 } from '../../test/test-support/store-fixture'
import { TestBackend } from '../../test/test-support/test-backend'
import { readArchive } from './test-support/export-archive'
import { GalleryClient } from './test-support/gallery-client'
import { galleryFixture } from './test-support/gallery-fixtures'
import { importTempFiles } from './test-support/import-harness'

const ZIP = 'application/zip'
const EXPORT_THREE = 'export-three.turbollm-chat.zip'

interface ImportedPart {
  requested?: { mode?: string; prompt?: string }
  mediaItems?: { type: string }[]
  notIncluded?: { type: string; mode?: string; prompt?: string }
}

interface ImportedChat {
  title: string
  modelKey: string
  messages: { role: string; content: string; generationParts?: ImportedPart[] }[]
}

/** The chat as the owner reads it back, without the IDs and times each import makes new. */
function comparable(chat: ImportedChat) {
  return {
    title: chat.title,
    model: chat.modelKey,
    messages: chat.messages.map((m) => ({
      role: m.role,
      content: m.content,
      parts: (m.generationParts ?? []).map((part) => ({
        requested: part.requested,
        items: (part.mediaItems ?? []).map((item) => item.type),
        notIncluded: part.notIncluded ? { type: part.notIncluded.type, mode: part.notIncluded.mode, prompt: part.notIncluded.prompt } : null,
      })),
    })),
  }
}

const TURNS = [1, 2, 3].map((n) => ({ prompt: `fixture prompt ${n}`, type: n === 3 ? 'video' : 'image' }))

function expectedChat(withMedia: boolean) {
  return {
    title: 'Fixture chat',
    model: 'fixture-model',
    messages: TURNS.flatMap((turn, n) => [
      { role: 'user', content: `make picture ${n + 1}`, parts: [] },
      {
        role: 'assistant',
        content: '',
        parts: [{
          requested: { mode: 'text_to_image', prompt: turn.prompt },
          items: withMedia ? [turn.type] : [],
          notIncluded: withMedia ? null : { type: turn.type, mode: 'text_to_image', prompt: turn.prompt },
        }],
      },
    ]),
  }
}

async function unheldDaemon(t: TestContext): Promise<MediaDaemon> {
  const daemon = await bootMediaDaemon({ backends: { test: new TestBackend() } })
  t.after(() => daemon.stop())
  return daemon
}

async function chatOf(daemon: MediaDaemon, id: string): Promise<ImportedChat> {
  const res = await fetch(`${daemon.origin}/api/v1/conversations/${id}`)
  assert.equal(res.status, 200)
  return (await res.json()) as ImportedChat
}

async function importLogged(daemon: MediaDaemon, withoutMedia: boolean) {
  const archive = galleryFixture(EXPORT_THREE)
  const capture = captureDaemonLog()
  try {
    const answer = await GalleryClient.owner(daemon.origin).importFile(archive, { contentType: ZIP, withoutMedia })
    return { archive, answer, logged: [...capture.lines] }
  } finally {
    capture.restore()
  }
}

test('TSUP-C-012.2 characterisation: export-three imports with no hold, answering 201 with skipped 0, its chat, three byte-identical items, an empty temp folder and one log line', async (t) => {
  const daemon = await unheldDaemon(t)
  const { archive, answer, logged } = await importLogged(daemon, false)

  assert.equal(answer.status, 201, `the import answered ${answer.status} ${JSON.stringify(answer.body)}`)
  assert.deepEqual(Object.keys(answer.body).sort(), ['id', 'skipped'])
  assert.equal(typeof answer.body.id, 'string')
  assert.equal(answer.body.skipped, 0)
  const chatId = answer.body.id as string

  assert.deepEqual(comparable(await chatOf(daemon, chatId)), expectedChat(true))

  const listed = (await GalleryClient.owner(daemon.origin).listingPages({ chat: chatId })).flat()
  const byName = new Map(readArchive(archive).map((entry) => [entry.name, entry]))
  const expectedItems = [
    { prompt: 'fixture prompt 1', type: 'image/png', entry: 'media/1.png' },
    { prompt: 'fixture prompt 2', type: 'image/png', entry: 'media/2.png' },
    { prompt: 'fixture prompt 3', type: 'video/mp4', entry: 'media/3.mp4' },
  ]
  assert.deepEqual(
    listed.map((item) => ({ prompt: item.prompt, type: item.media_type, origin: item.origin.kind })).sort((a, b) => String(a.prompt).localeCompare(String(b.prompt))),
    expectedItems.map((item) => ({ prompt: item.prompt, type: item.type, origin: 'chat' })),
  )
  for (const expected of expectedItems) {
    const item = listed.find((candidate) => candidate.prompt === expected.prompt)
    assert.ok(item, `an item for ${expected.prompt}`)
    const file = await daemon.client.mediaFile(item.id)
    assert.equal(file.status, 200)
    assert.equal(sha256(file.bytes), byName.get(expected.entry)?.sha256, `${expected.entry} reads back byte-identical`)
  }

  assert.deepEqual(importTempFiles(daemon), [], 'nothing left in the import temp folder')
  const importLines = logged.filter((line) => line.includes(chatId))
  assert.equal(importLines.length, 1, `one log line names the new chat, found ${JSON.stringify(importLines)}`)
  assert.match(importLines[0] ?? '', /\[gallery\] import into new chat \S+: 3 items, 0 skipped, 1592 bytes, ok/)
})

test('TSUP-C-012.2 characterisation: export-three imported without media answers 201 with skipped 3, one not-included placeholder per entry, no item, an empty temp folder and one log line', async (t) => {
  const daemon = await unheldDaemon(t)
  const { answer, logged } = await importLogged(daemon, true)

  assert.equal(answer.status, 201, `the import answered ${answer.status} ${JSON.stringify(answer.body)}`)
  assert.deepEqual(Object.keys(answer.body).sort(), ['id', 'skipped'])
  assert.equal(answer.body.skipped, 3)
  const chatId = answer.body.id as string

  assert.deepEqual(comparable(await chatOf(daemon, chatId)), expectedChat(false))
  assert.deepEqual((await GalleryClient.owner(daemon.origin).listingPages({ chat: chatId })).flat(), [], 'no media item')
  assert.deepEqual(importTempFiles(daemon), [], 'nothing left in the import temp folder')
  const importLines = logged.filter((line) => line.includes(chatId))
  assert.equal(importLines.length, 1, `one log line names the new chat, found ${JSON.stringify(importLines)}`)
  assert.match(importLines[0] ?? '', /\[gallery\] import into new chat \S+: 0 items, 3 skipped, 0 bytes, ok/)
})
