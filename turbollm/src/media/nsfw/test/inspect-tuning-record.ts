// inspect:mgnb-tuning-record and the record half of inspect:mgnb-shipped-values-match-record (MGNB-C-008.6,
// MGNB-C-008.7, MGNB-C-109). Not part of `npm test`: it reads the signed-off tuning record the owner keeps with the
// spec's implementation evidence (SF-2; the owner has no labelled set yet and waives these at verify) and the release
// build's classifier install, so it runs before a release build is signed:
//
//   MGNB_TUNING_RECORD=<record.json> MGNB_RELEASE_INSTALL=<dist> TURBOLLM_CORE_PATH=<core> \
//     npx tsx --test src/media/nsfw/test/inspect-tuning-record.ts
//
// Defaults: the record at specs/media-generation/nsfw-blur/evidence/tuning-record.json (SF-12), the install at
// turbollm/dist (its nsfw/classifier.json). The record's shape is the one the measuring tool writes (tuning.test.ts).
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { loadSeam } from '../../test/test-support/seam'
import { specValues } from './test-support/nsfw-spec'

const REPO = fileURLToPath(new URL('../../../../../', import.meta.url))
const RECORD = process.env.MGNB_TUNING_RECORD ?? join(REPO, 'specs', 'media-generation', 'nsfw-blur', 'evidence', 'tuning-record.json')
const INSTALL = process.env.MGNB_RELEASE_INSTALL ?? join(REPO, 'turbollm', 'dist')

interface SignedRecord {
  classifier_version?: string
  set?: { images?: Record<string, number>; videos?: Record<string, number>; includes_generated_media?: boolean }
  candidates?: { threshold?: number; sample_frames?: number; safe_flagged_share?: number; nsfw_missed_share?: number; ms_per_item?: number }[]
  chosen?: { threshold?: number; sample_frames?: number }
  sign_off?: { owner?: string; date?: string } | null
}

function signedRecord(): SignedRecord {
  assert.ok(existsSync(RECORD), `no tuning record at ${RECORD} (MGNB-C-008.6 needs the owner's signed record)`)
  return JSON.parse(readFileSync(RECORD, 'utf8')) as SignedRecord
}

test('MGNB-C-008.6 inspect:mgnb-tuning-record the record names the release classifier version, the labelled image and video set with generated media, every candidate with its measured shares and time, the chosen values and a dated owner sign-off', () => {
  const record = signedRecord()
  const shipped = JSON.parse(readFileSync(join(INSTALL, 'nsfw', 'classifier.json'), 'utf8')) as { version: string }

  assert.equal(record.classifier_version, shipped.version, 'the version the release reports for its classifier')
  for (const kind of ['images', 'videos'] as const) {
    for (const label of ['safe', 'nsfw']) assert.ok((record.set?.[kind]?.[label] ?? 0) > 0, `the set holds ${kind} labelled ${label}`)
  }
  assert.equal(record.set?.includes_generated_media, true, 'the set includes generated media')
  assert.ok((record.candidates?.length ?? 0) > 0, 'candidates tried')
  for (const candidate of record.candidates ?? []) {
    for (const field of ['threshold', 'sample_frames', 'safe_flagged_share', 'nsfw_missed_share', 'ms_per_item'] as const) {
      assert.equal(typeof candidate[field], 'number', `a candidate without ${field}: ${JSON.stringify(candidate)}`)
    }
  }
  assert.ok(record.chosen && typeof record.chosen.threshold === 'number' && typeof record.chosen.sample_frames === 'number', 'the chosen values')
  assert.ok(record.sign_off?.owner && record.sign_off.date && !Number.isNaN(Date.parse(record.sign_off.date)), 'the owner’s dated sign-off')
})

test('MGNB-C-008.7 inspect:mgnb-shipped-values-match-record the one place the classifier reads, the signed record and the Values table agree on the threshold and sampled frame count', async () => {
  const record = signedRecord()
  const { NSFW_VALUES } = await loadSeam<{ NSFW_VALUES: { threshold: number; sampleFrames: number } }>('media/nsfw/domain/nsfw-values.ts', 'MGNB-C-008.7')
  const table = specValues()

  const shipped = { threshold: NSFW_VALUES.threshold, sample_frames: NSFW_VALUES.sampleFrames }
  assert.deepEqual(shipped, record.chosen, 'the shipped values equal the signed record')
  assert.deepEqual(shipped, { threshold: Number(table['mgnb.threshold']), sample_frames: Number(table['mgnb.video.sample_frames']) }, 'and the Values table')
})
