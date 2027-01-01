// The gallery fixtures (checks.md, Harness: gallery fixtures). The archives listed in fixtures/manifest.json are
// produced by `tools/reference/mggl_fixtures.py` but kept out of git (`*.zip`), so they are written at test time from
// the same generator into a scratch directory and checked against the manifest's SHA-256. The `--large` archives are
// multi-GiB; the checks that need them use small archives built here instead, whose central directories declare the
// same sizes (MGGL-C-106: the directory is checked before anything is unpacked), so no test writes gigabytes.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32 } from 'node:zlib'
import { tmpDir } from '../../../../test-support/tmp'
import { buildZipArchive, type ZipMember } from '../../../../test-support/zip-archive'
import { fixtureBytes } from '../../../test/test-support/vectors'
import { CHAT_ENTRY, sha256Hex } from './export-archive'
import { galleryFixtureBytes, galleryFixturePath } from './gallery-vectors'

const TOOLS = fileURLToPath(new URL('../../../../../../tools/reference/', import.meta.url))
const GENERATOR_DEADLINE_MS = 120_000
const WRITE_COMMITTED = [
  'import json, sys',
  'from pathlib import Path',
  'import mggl_fixtures',
  'out = Path(sys.argv[1])',
  'for name, content in mggl_fixtures.fixture_files().items():',
  '    (out / name).write_bytes(content)',
].join('\n')

/** The scratch directory the generator wrote into, once per test process. */
const generated = new Map<'dir', string>()

/** A fixture of fixtures/manifest.json by name: committed files from the spec folder, generated archives from the
 *  generator, each checked against the manifest's SHA-256. */
export function galleryFixture(name: string): Buffer {
  const manifest = JSON.parse(galleryFixtureBytes('manifest.json').toString('utf8')) as { sha256: Record<string, string> }
  const expected = manifest.sha256[name]
  assert.ok(expected, `fixtures/manifest.json lists no ${name}`)
  const bytes = name.endsWith('.zip') ? readFileSync(join(generatedDir(), name)) : readFileSync(galleryFixturePath(name))
  assert.equal(sha256Hex(bytes), expected, `${name} differs from fixtures/manifest.json`)
  return bytes
}

function generatedDir(): string {
  const known = generated.get('dir')
  if (known) return known
  const dir = tmpDir('mggl-fixtures-')
  const run = spawnSync('python3', ['-B', '-c', WRITE_COMMITTED, dir], { cwd: TOOLS, encoding: 'utf8', timeout: GENERATOR_DEADLINE_MS })
  assert.equal(run.status, 0, `tools/reference/mggl_fixtures.py failed: ${run.stderr}`)
  generated.set('dir', dir)
  return dir
}

export interface Described {
  name: string
  bytes: Buffer
  /** What the chat file says of the entry; defaults to the entry's own size and hash. */
  declared?: { bytes?: number; sha256?: string; type?: string }
  prompt?: string
}

/** A with-media chat file describing `described`, one user and one assistant turn per item, as the generator writes. */
export function chatFileFor(described: Described[], title = 'Fixture chat'): Buffer {
  const messages = described.flatMap((item, index) => [
    { role: 'user', content: `make picture ${index + 1}`, ts: '2026-12-01T10:00:00.000Z' },
    {
      role: 'assistant',
      content: '',
      ts: '2026-12-01T10:00:30.000Z',
      media: [
        {
          type: item.declared?.type ?? (item.name.endsWith('.mp4') ? 'video' : 'image'),
          mode: 'text_to_image',
          prompt: item.prompt ?? `fixture prompt ${index + 1}`,
          created: `2026-12-01T10:0${index % 10}:30.000Z`,
          entry: item.name,
          bytes: item.declared?.bytes ?? item.bytes.length,
          sha256: item.declared?.sha256 ?? sha256Hex(item.bytes),
        },
      ],
    },
  ])
  const chat = {
    turbollm_version: '0.0.0-fixture',
    exported_at: '2026-12-01T12:00:00.000Z',
    format: 'export',
    chat_id: 'fixture-chat',
    title,
    model: 'fixture-model',
    persona: 'default',
    messages,
    settings_snapshot: { keepN: 1, autoSwap: true, tavilyConfigured: false },
    files_included: 'generated_media',
  }
  return Buffer.from(`${JSON.stringify(chat, null, 2)}\n`)
}

/** A stored archive: the chat file first, then each member (members may lie about their sizes). */
export function archiveOf(chatFile: Buffer | null, members: ZipMember[]): Buffer {
  const all: ZipMember[] = chatFile ? [{ name: CHAT_ENTRY, data: chatFile, method: 0 }, ...members] : members
  return buildZipArchive(all)
}

/** The parent's 4x4 PNG with a private chunk naming `seed`, so each item has its own bytes and hash. */
export function seededPng(seed: number): Buffer {
  const png = fixtureBytes('input-4x4.png')
  const iend = png.length - 12
  const typeAndData = Buffer.concat([Buffer.from('tsTe', 'latin1'), Buffer.from(`seed-${seed}`)])
  const chunk = Buffer.alloc(8 + typeAndData.length)
  chunk.writeUInt32BE(typeAndData.length - 4, 0)
  typeAndData.copy(chunk, 4)
  chunk.writeUInt32BE(crc32(typeAndData), 4 + typeAndData.length)
  return Buffer.concat([png.subarray(0, iend), chunk, png.subarray(iend)])
}

/** The MP4 header of the parent's size-limit files, padded with zero bytes to `total`. */
export function paddedVideoBytes(total: number): Buffer {
  const head = Buffer.from('000000186674797069736f6d0000020069736f6d6d703431', 'hex')
  const bytes = Buffer.alloc(total)
  head.copy(bytes)
  return bytes
}
