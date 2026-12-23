// flow:errs-janitor-malformed-row and flow:errs-janitor-readable-rows (checks.md): one cleanup run per
// errs_attachment_collect case over a real chat database, malformed values holding the planted contents. Warn lines
// come from the one shared daemon log capture, judged by errs_warn_lines.
//
// Run: npx tsx --test --test-concurrency=1 src/chat/attachment-janitor.errs.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AttachmentJanitorSummary } from './attachment-janitor'
import { captureDaemonLog, type LogCapture } from '../media/test/test-support/jobs-capture'
import { type CollectExpect, type CollectInput, JanitorFixture } from '../test/test-support/errs/janitor-driver'
import { errsCase, loadErrsVectors } from '../test/test-support/errs/vectors'
import { assertDaemonWarnLines } from '../test/test-support/errs/warn-lines'

const COLLECT = loadErrsVectors<CollectInput, CollectExpect>('errs_attachment_collect')
const MALFORMED_RUNS = ['ac-002', 'ac-003', 'ac-004', 'ac-009', 'ac-010', 'ac-011', 'ac-012', 'ac-013']

interface CaseRun {
  deleted: string[]
  summary: AttachmentJanitorSummary | null
  capture: LogCapture
  fixture: JanitorFixture
}

function fileNames(input: CollectInput): string[] {
  return input.files.map((file) => file.name)
}

async function runOnce(fixture: JanitorFixture, files: readonly string[]): Promise<{ deleted: string[]; summary: AttachmentJanitorSummary | null; capture: LogCapture }> {
  const before = fixture.caseFilesLeft(files)
  const capture = captureDaemonLog()
  let summary: AttachmentJanitorSummary | null
  try {
    summary = await fixture.run()
  } finally {
    capture.restore()
  }
  const left = fixture.caseFilesLeft(files)
  return { deleted: before.filter((name) => !left.includes(name)), summary, capture }
}

async function runCase(id: string, check: (run: CaseRun) => void): Promise<void> {
  const entry = errsCase(COLLECT, id)
  const fixture = JanitorFixture.create(entry.input, entry.expect.warned)
  try {
    check({ ...(await runOnce(fixture, fileNames(entry.input))), fixture })
  } finally {
    fixture.close()
  }
}

for (const id of ['ac-002', 'ac-003', 'ac-009']) {
  test(`ERRS-C-005.1 vector:errs_attachment_collect/${id} a cleanup run deletes no attachment file, including old files no readable row names: ${errsCase(COLLECT, id).note}`, async () => {
    await runCase(id, ({ deleted }) => assert.deepEqual(deleted, [], 'no attachment file deleted'))
  })
}

test('ERRS-C-107.1 a run that met a malformed row reports zero attachment files deleted', async () => {
  for (const id of MALFORMED_RUNS) {
    await runCase(id, ({ summary }) => assert.equal(summary?.deleted, 0, `${id}: the run's summary`))
  }
})

test('ERRS-C-005.2 the run writes a warn line naming the message ID and no part of the attachments value', async () => {
  for (const id of MALFORMED_RUNS) {
    await runCase(id, ({ capture }) => {
      for (const warned of errsCase(COLLECT, id).expect.warned) {
        assertDaemonWarnLines(capture, `${id}: message ${warned}`, { count: 1, names: ['[attachments]', warned] })
      }
    })
  }
})

test('ERRS-C-005.3 vector:errs_attachment_collect/ac-004 a local row with inline images whose value is malformed is left byte-for-byte unchanged by the backfill and named in a warn line', async () => {
  await runCase('ac-004', ({ fixture, capture }) => {
    assert.equal(fixture.storedText('m3'), fixture.written.get('m3'), 'm3 reads back as written')
    assertDaemonWarnLines(capture, 'm3', { count: 1, names: ['[attachments]', 'm3'] })
  })
})

for (const id of ['ac-010', 'ac-011', 'ac-012', 'ac-013']) {
  const entry = errsCase(COLLECT, id)
  test(`ERRS-C-005.7 vector:errs_attachment_collect/${id} ${entry.note}`, async () => {
    await runCase(id, ({ deleted, fixture, capture }) => {
      assert.deepEqual(deleted, entry.expect.deleted, 'no attachment file deleted')
      for (const unchanged of entry.expect.unchanged) assert.equal(fixture.storedText(unchanged), fixture.written.get(unchanged), `${unchanged} byte for byte as written`)
      for (const warned of entry.expect.warned) assertDaemonWarnLines(capture, `${id}: ${warned}`, { count: 1, names: ['[attachments]', warned] })
    })
  })
}

test('ERRS-C-005.8 vector:errs_attachment_collect/ac-012 a malformed row met by both the backfill and the collection in one run is named in exactly one warn line', async () => {
  await runCase('ac-012', ({ capture }) => assertDaemonWarnLines(capture, 'm7 in one run', { count: 1, names: ['[attachments]', 'm7'] }))
})

test('ERRS-C-005.6 after the malformed row is repaired or deleted, the next run deletes unreferenced files again (ac-002 then ac-005; ac-002 rows then ac-006)', async () => {
  const malformed = errsCase(COLLECT, 'ac-002')
  const repaired = errsCase(COLLECT, 'ac-005')
  const fixture = JanitorFixture.create(malformed.input, malformed.expect.warned)
  try {
    const files = fileNames(malformed.input)
    assert.deepEqual((await runOnce(fixture, files)).deleted, [], 'the malformed run deletes none')
    fixture.repairRow('m2', '["attachment:f1.png"]')
    assert.deepEqual((await runOnce(fixture, files)).deleted, repaired.expect.deleted, 'after the repair: as ac-005')
  } finally {
    fixture.close()
  }
  const removed = errsCase(COLLECT, 'ac-006')
  const second = JanitorFixture.create({ ...removed.input, rows: malformed.input.rows }, malformed.expect.warned)
  try {
    const files = fileNames(removed.input)
    assert.deepEqual((await runOnce(second, files)).deleted, [], 'the malformed run deletes none')
    second.deleteRow('m2')
    assert.deepEqual((await runOnce(second, files)).deleted, removed.expect.deleted, 'after the deletion: as ac-006')
  } finally {
    second.close()
  }
})
