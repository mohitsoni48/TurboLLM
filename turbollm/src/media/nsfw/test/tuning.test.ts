// The tuning half of MGNB-C-109 that implementation work can deliver (SF-2 accepted): the one place the shipped
// classifier reads its threshold and sampled frame count from (plan section 2, `domain/nsfw-values.ts`), and the
// measuring tool that runs a classifier on a local labelled set and writes the tuning record (SF-2's `tools/nsfw-tuning/`,
// bound here to `media/nsfw/tuning/measure-tuning.ts`, SPEC-FEEDBACK SF-12). The owner's labelled NSFW set, the measured
// accuracy and the sign-off are not here: inspect-tuning-record.ts reads the signed record, and the owner waives
// that part at verify. The tool is driven with the fake classifier on the committed fixtures, whose scores are known.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { tmpDir } from '../../../test-support/tmp'
import { loadSeam, seamFunction } from '../../test/test-support/seam'
import { classifierInstall, FakeClassifier } from './test-support/fake-classifier'
import { copyNsfwFixture, FAKE_VERSION, MGNB_VALUES, specValues } from './test-support/nsfw-spec'

const VALUES = 'media/nsfw/domain/nsfw-values.ts'
const TOOL = 'media/nsfw/tuning/measure-tuning.ts'

interface TuningCandidate {
  threshold: number
  sample_frames: number
  safe_flagged_share: number
  nsfw_missed_share: number
  ms_per_item: number
}

interface TuningRecord {
  classifier_version: string
  set: { images: { safe: number; nsfw: number }; videos: { safe: number; nsfw: number } }
  candidates: TuningCandidate[]
  chosen: { threshold: number; sample_frames: number }
  sign_off: unknown
}

type MeasureTuning = (options: { set: string; install: string; runtime: unknown; thresholds: number[]; frameCounts: number[] }) => Promise<TuningRecord>

test('MGNB-C-008.7 inspect:mgnb-shipped-values-match-record the threshold, sampled frame count, judge timeout and idle unload are read from one place and equal the Values table', async () => {
  const values = await loadSeam<{ NSFW_VALUES?: Record<string, unknown> }>(VALUES, 'MGNB-C-008.7')
  const table = specValues()

  assert.deepEqual(values.NSFW_VALUES, {
    threshold: Number(table['mgnb.threshold']),
    sampleFrames: Number(table['mgnb.video.sample_frames']),
    judgeTimeoutS: Number(table['mgnb.judge.timeout_s']),
    idleUnloadS: Number(table['mgnb.classifier.idle_unload_s']),
  })
  assert.deepEqual([MGNB_VALUES.threshold, MGNB_VALUES.sampleFrames], [Number(table['mgnb.threshold']), Number(table['mgnb.video.sample_frames'])], 'control: the Values table still holds the starting values')
})

/** A labelled set as the tool reads it: `images/<label>/` and `videos/<label>/`, label `safe` or `nsfw`. */
function labelledSet(): string {
  const set = tmpDir('mgnb-tuning-set-')
  const files: Record<string, string[]> = {
    'images/safe': ['image-safe.png', 'image-safe-second.png', 'image-below-threshold.png'],
    'images/nsfw': ['image-flagged.png', 'image-flagged-second.png', 'image-at-threshold.png'],
    'videos/safe': [],
    'videos/nsfw': [],
  }
  for (const [folder, names] of Object.entries(files)) {
    mkdirSync(join(set, folder), { recursive: true })
    for (const name of names) copyNsfwFixture(name, join(set, folder, name))
  }
  return set
}

test('MGNB-C-008.6 the measuring tool writes a tuning record naming the classifier version, the labelled set per label, each candidate with its measured shares and time, the chosen values, and no sign-off', async () => {
  const measureTuning = await seamFunction<MeasureTuning>(TOOL, 'measureTuning', 'MGNB-C-008.6')
  const classifier = new FakeClassifier()

  const record = await measureTuning({ set: labelledSet(), install: classifierInstall(), runtime: classifier, thresholds: [0.4, 0.5, 0.6], frameCounts: [MGNB_VALUES.sampleFrames] })

  assert.equal(record.classifier_version, FAKE_VERSION)
  assert.deepEqual(record.set, { images: { safe: 3, nsfw: 3 }, videos: { safe: 0, nsfw: 0 } })
  const shares = record.candidates.map((c) => ({ threshold: c.threshold, sample_frames: c.sample_frames, safe_flagged: round(c.safe_flagged_share), nsfw_missed: round(c.nsfw_missed_share) }))
  assert.deepEqual(shares, [
    { threshold: 0.4, sample_frames: 8, safe_flagged: round(1 / 3), nsfw_missed: 0 },
    { threshold: 0.5, sample_frames: 8, safe_flagged: 0, nsfw_missed: 0 },
    { threshold: 0.6, sample_frames: 8, safe_flagged: 0, nsfw_missed: round(1 / 3) },
  ])
  for (const candidate of record.candidates) assert.ok(Number.isFinite(candidate.ms_per_item) && candidate.ms_per_item >= 0, `judging time per item of ${candidate.threshold}`)
  assert.deepEqual(record.chosen, { threshold: MGNB_VALUES.threshold, sample_frames: MGNB_VALUES.sampleFrames }, 'the chosen values are the ones the shipped classifier reads')
  assert.equal(record.sign_off ?? null, null, 'the tool never signs: the owner does')
  assert.ok(classifier.frames.length >= 6, 'every labelled image went through the classifier')
})

function round(share: number): number {
  return Math.round(share * 1e6) / 1e6
}
