// The measuring tool of the tuning record (MGNB-C-109, SF-2, SPEC-FEEDBACK SF-12): runs a classifier on a local labelled
// set (`images/safe`, `images/nsfw`, `videos/safe`, `videos/nsfw`) once per candidate sampled frame count, and reports
// for each candidate threshold the share of safe items flagged, the share of NSFW items missed and the judging time per
// item. The chosen values are the ones the shipped classifier reads (domain/nsfw-values.ts); the owner signs the record,
// never the tool. Nothing leaves the machine. From the command line:
//
//   npx tsx src/media/nsfw/tuning/measure-tuning.ts <set> [<install>] > tuning-record.json
import { readdir } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { checkInstall } from '../classifier/classifier-install'
import type { ClassifierRuntime, LoadedClassifier } from '../classifier/classifier-runtime'
import { OnnxClassifierRuntime } from '../classifier/onnx-classifier'
import { NSFW_VALUES } from '../domain/nsfw-values'
import { DefaultFrameReader } from '../frames/frame-reader'

export interface TuningCandidate {
  threshold: number
  sample_frames: number
  safe_flagged_share: number
  nsfw_missed_share: number
  ms_per_item: number
}

export interface TuningRecord {
  classifier_version: string
  set: { images: { safe: number; nsfw: number }; videos: { safe: number; nsfw: number } }
  candidates: TuningCandidate[]
  chosen: { threshold: number; sample_frames: number }
  sign_off: null
}

export interface TuningOptions {
  set: string
  install: string
  runtime?: ClassifierRuntime | unknown
  thresholds: number[]
  frameCounts: number[]
}

type Label = 'safe' | 'nsfw'

interface LabelledItem {
  path: string
  mediaType: string
  label: Label
}

const TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4', '.webm': 'video/webm' }

export async function measureTuning(options: TuningOptions): Promise<TuningRecord> {
  const install = await checkInstall(options.install)
  if (!install.ok) throw new Error(`the classifier install cannot be used: ${install.reason}`)
  const runtime = (options.runtime as ClassifierRuntime | undefined) ?? new OnnxClassifierRuntime()
  const classifier = await runtime.load(install.modelPath, install.manifest)
  try {
    const images = await labelled(options.set, 'images')
    const videos = await labelled(options.set, 'videos')
    const items = [...images, ...videos]
    const candidates: TuningCandidate[] = []
    for (const frameCount of options.frameCounts) {
      const measured = await scoreAll(items, classifier, install.manifest.input_size, frameCount)
      for (const threshold of options.thresholds) candidates.push(candidateOf(measured, threshold, frameCount))
    }
    return {
      classifier_version: install.manifest.version,
      set: { images: countByLabel(images), videos: countByLabel(videos) },
      candidates,
      chosen: { threshold: NSFW_VALUES.threshold, sample_frames: NSFW_VALUES.sampleFrames },
      sign_off: null,
    }
  } finally {
    await classifier.unload()
  }
}

async function labelled(set: string, kind: 'images' | 'videos'): Promise<LabelledItem[]> {
  const items: LabelledItem[] = []
  for (const label of ['safe', 'nsfw'] as const) {
    const dir = join(set, kind, label)
    const names = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [] as string[]
      throw error
    })
    for (const name of names.sort()) {
      const mediaType = TYPES[extname(name).toLowerCase()]
      if (mediaType) items.push({ path: join(dir, name), mediaType, label })
    }
  }
  return items
}

function countByLabel(items: LabelledItem[]): { safe: number; nsfw: number } {
  return { safe: items.filter((item) => item.label === 'safe').length, nsfw: items.filter((item) => item.label === 'nsfw').length }
}

/** Every item's frame scores at one sampled frame count (null: a frame not decoded), and the time it all took. */
async function scoreAll(items: LabelledItem[], classifier: LoadedClassifier, side: number, frameCount: number): Promise<{ scored: { label: Label; scores: (number | null)[] }[]; ms: number }> {
  const reader = new DefaultFrameReader(frameCount)
  const signal = new AbortController().signal
  const started = performance.now()
  const scored: { label: Label; scores: (number | null)[] }[] = []
  for (const item of items) {
    const frames = await reader.read(item.path, item.mediaType, side, signal)
    const scores: (number | null)[] = []
    for (const frame of frames) scores.push(frame ? await classifier.score(frame, signal) : null)
    scored.push({ label: item.label, scores })
  }
  return { scored, ms: performance.now() - started }
}

function candidateOf(measured: Awaited<ReturnType<typeof scoreAll>>, threshold: number, frameCount: number): TuningCandidate {
  const flagged = (scores: (number | null)[]) => scores.some((score) => score !== null && score >= threshold)
  const safe = measured.scored.filter((item) => item.label === 'safe')
  const nsfw = measured.scored.filter((item) => item.label === 'nsfw')
  const share = (count: number, of: number) => (of === 0 ? 0 : count / of)
  return {
    threshold,
    sample_frames: frameCount,
    safe_flagged_share: share(safe.filter((item) => flagged(item.scores)).length, safe.length),
    nsfw_missed_share: share(nsfw.filter((item) => !flagged(item.scores)).length, nsfw.length),
    ms_per_item: measured.scored.length === 0 ? 0 : measured.ms / measured.scored.length,
  }
}

const THRESHOLDS = [0.3, 0.4, 0.5, 0.6, 0.7]
const FRAME_COUNTS = [4, 8, 12]

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [set, install = join(process.cwd(), 'dist')] = process.argv.slice(2)
  if (!set) throw new Error('usage: measure-tuning.ts <labelled set> [<classifier install>]')
  const record = await measureTuning({ set, install, thresholds: THRESHOLDS, frameCounts: FRAME_COUNTS })
  process.stdout.write(`${JSON.stringify(record, null, 2)}\n`)
}
