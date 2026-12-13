// The open-licensed English speech clips in web/test-fixtures/voice are the shared ground truth for voice tests
// (turn-taking, barge-in, backchannels, VAD). They are redistributed third-party audio, so this guards both the
// audio format the tests assume and the licensing paperwork that makes shipping them in the repo legitimate.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const FIXTURES_DIR = join(import.meta.dirname, '..', '..', '..', 'test-fixtures', 'voice')
const SUPPORT_FILES = ['NOTICE.md', 'build-fixtures.py', 'manifest.json']
const ALLOWED_LICENSES = ['CC0-1.0', 'CC-BY-4.0', 'CC-BY-3.0', 'PD']
const PLANNED_COUNTS = { interruption: 5, backchannel: 5, complete: 6, incomplete: 5, assistant: 1, nonspeech: 4 }
const SAMPLE_RATE = 16000
const DURATION_TOLERANCE_MS = 20
const MAX_FOLDER_BYTES = 5 * 1024 * 1024

type Category = keyof typeof PLANNED_COUNTS

interface FixtureEntry {
  file: string
  category: Category
  transcript: string | null
  labels: { speech: boolean; endOfTurn: boolean | null; backchannel: boolean }
  durationMs: number
  source: { dataset: string; url: string; segments: Array<{ id: string; startSec: number; endSec: number }> }
  license: string
  attribution: string
}

interface WavFormat {
  audioFormat: number
  channels: number
  sampleRate: number
  bitsPerSample: number
  dataBytes: number
}

const manifest = readManifest()

describe('voice test fixtures: audio', () => {
  it.each(manifest.map((entry) => [entry.file, entry] as const))('%s is 16 kHz mono PCM16 of its stated length', (
    _file,
    entry,
  ) => {
    const wav = readWavFormat(join(FIXTURES_DIR, entry.file))
    expect(wav).toMatchObject({ audioFormat: 1, channels: 1, sampleRate: SAMPLE_RATE, bitsPerSample: 16 })
    expect(Math.abs(durationMsOf(wav) - entry.durationMs)).toBeLessThanOrEqual(DURATION_TOLERANCE_MS)
  })

  it('has no clip the manifest does not describe, and no stray file', () => {
    const files = readdirSync(FIXTURES_DIR)
    const clips = files.filter((file) => file.endsWith('.wav'))
    expect(clips.sort()).toEqual(manifest.map((entry) => entry.file).sort())
    expect(files.filter((file) => !file.endsWith('.wav')).sort()).toEqual(SUPPORT_FILES)
  })

  it('stays under 5 MB in total', () => {
    const totalBytes = readdirSync(FIXTURES_DIR).reduce((sum, file) => sum + statSync(join(FIXTURES_DIR, file)).size, 0)
    expect(totalBytes).toBeLessThan(MAX_FOLDER_BYTES)
  })
})

describe('voice test fixtures: catalogue', () => {
  it('has the planned number of clips in each category', () => {
    const counts = Object.fromEntries(Object.keys(PLANNED_COUNTS).map((category) => [category, 0]))
    for (const entry of manifest) counts[entry.category] = (counts[entry.category] ?? 0) + 1
    expect(counts).toEqual(PLANNED_COUNTS)
  })

  it('names each clip after its category', () => {
    for (const entry of manifest) expect(entry.file).toMatch(new RegExp(`^${entry.category}-\\d{2}-[a-z0-9-]+\\.wav$`))
  })

  it('labels speech, backchannels and end of turn consistently with the category', () => {
    for (const entry of manifest) {
      expect(entry.labels.speech, entry.file).toBe(entry.category !== 'nonspeech')
      expect(entry.labels.backchannel, entry.file).toBe(entry.category === 'backchannel')
      if (!entry.labels.speech) expect(entry.labels.endOfTurn, entry.file).toBeNull()
      if (entry.category === 'incomplete') expect(entry.labels.endOfTurn, entry.file).toBe(false)
      if (entry.category === 'complete') expect(entry.labels.endOfTurn, entry.file).toBe(true)
    }
  })

  it('traces every clip to a cut of a named source', () => {
    for (const entry of manifest) {
      expect(entry.source.dataset, entry.file).not.toBe('')
      expect(entry.source.url, entry.file).toMatch(/^https:\/\//)
      expect(entry.source.segments.length, entry.file).toBeGreaterThan(0)
      for (const segment of entry.source.segments) expect(segment.endSec, entry.file).toBeGreaterThan(segment.startSec)
    }
  })
})

describe('voice test fixtures: licensing', () => {
  const notice = readFileSync(join(FIXTURES_DIR, 'NOTICE.md'), 'utf8')

  it('uses only licenses that allow redistribution in the repo', () => {
    for (const entry of manifest) expect(ALLOWED_LICENSES, entry.file).toContain(entry.license)
  })

  it('attributes every clip, and credits every CC-BY source in NOTICE.md', () => {
    for (const entry of manifest) {
      expect(entry.attribution, entry.file).not.toBe('')
      if (entry.license.startsWith('CC-BY')) expect(notice, entry.file).toContain(entry.source.dataset)
    }
  })

  it('states in NOTICE.md that the clips were modified', () => {
    expect(notice).toContain('trimmed and resampled to 16 kHz mono (modified)')
  })
})

function readManifest(): FixtureEntry[] {
  return JSON.parse(readFileSync(join(FIXTURES_DIR, 'manifest.json'), 'utf8')) as FixtureEntry[]
}

function durationMsOf(wav: WavFormat): number {
  const bytesPerSecond = wav.sampleRate * wav.channels * (wav.bitsPerSample / 8)
  return (wav.dataBytes / bytesPerSecond) * 1000
}

function readWavFormat(path: string): WavFormat {
  const bytes = readFileSync(path)
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`${path} is not a RIFF/WAVE file`)
  }
  const chunks = riffChunks(bytes)
  const fmt = chunks.get('fmt ')
  const data = chunks.get('data')
  if (!fmt || !data) throw new Error(`${path} lacks a fmt or data chunk`)
  return {
    audioFormat: bytes.readUInt16LE(fmt.offset),
    channels: bytes.readUInt16LE(fmt.offset + 2),
    sampleRate: bytes.readUInt32LE(fmt.offset + 4),
    bitsPerSample: bytes.readUInt16LE(fmt.offset + 14),
    dataBytes: data.size,
  }
}

function riffChunks(bytes: Buffer): Map<string, { offset: number; size: number }> {
  const chunks = new Map<string, { offset: number; size: number }>()
  let cursor = 12
  while (cursor + 8 <= bytes.length) {
    const size = bytes.readUInt32LE(cursor + 4)
    chunks.set(bytes.toString('ascii', cursor, cursor + 4), { offset: cursor + 8, size })
    cursor += 8 + size + (size % 2)
  }
  return chunks
}
