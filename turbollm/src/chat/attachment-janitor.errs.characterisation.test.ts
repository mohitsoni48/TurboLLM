// flow:errs-janitor-malformed-row and flow:errs-janitor-readable-rows, characterisation half (checks.md): the other
// sweeps still run in a run that met a malformed row, readable rows collect as today, and the vector's boundary and
// control cases (ac-007, ac-008, ac-014). Passes before and after the error-surfacing change.
//
// Run: npx tsx --test --test-concurrency=1 src/chat/attachment-janitor.errs.characterisation.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { captureDaemonLog } from '../media/test/test-support/jobs-capture'
import { type CollectExpect, type CollectInput, JanitorFixture } from '../test/test-support/errs/janitor-driver'
import { errsCase, loadErrsVectors } from '../test/test-support/errs/vectors'

const COLLECT = loadErrsVectors<CollectInput, CollectExpect>('errs_attachment_collect')

function fileNames(input: CollectInput): string[] {
  return input.files.map((file) => file.name)
}

async function runCase(id: string): Promise<{ deleted: string[]; fixture: JanitorFixture }> {
  const entry = errsCase(COLLECT, id)
  const fixture = JanitorFixture.create(entry.input, entry.expect.warned)
  const capture = captureDaemonLog()
  try {
    await fixture.run()
  } finally {
    capture.restore()
  }
  const left = fixture.caseFilesLeft(fileNames(entry.input))
  return { deleted: fileNames(entry.input).filter((name) => !left.includes(name)).sort(), fixture }
}

test('ERRS-C-005.4 (characterisation) in a run that met a malformed row, the media, folder-file and thumbnail sweeps still run', async () => {
  for (const id of ['ac-002', 'ac-003', 'ac-004', 'ac-009', 'ac-010', 'ac-011', 'ac-012', 'ac-013']) {
    const { fixture } = await runCase(id)
    try {
      assert.deepEqual(fixture.sweeps, { media: 1, folderFiles: 1, thumbnails: 1 }, `${id}: each sweep ran once`)
    } finally {
      fixture.close()
    }
  }
})

for (const id of ['ac-001', 'ac-008', 'ac-007', 'ac-014']) {
  const entry = errsCase(COLLECT, id)
  const criterion = id === 'ac-014' ? 'ERRS-C-005.7' : 'ERRS-C-005.5'
  test(`${criterion} (characterisation) vector:errs_attachment_collect/${id} ${entry.note}`, async () => {
    const { deleted, fixture } = await runCase(id)
    try {
      assert.deepEqual(deleted, entry.expect.deleted, 'the attachment files the run deleted')
      assert.deepEqual(fixture.sweeps, { media: 1, folderFiles: 1, thumbnails: 1 })
    } finally {
      fixture.close()
    }
  })
}
