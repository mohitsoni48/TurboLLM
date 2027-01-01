// media-store-integrity: the media store is split into parts within the project's line limit (MSTI-C-001.4,
// MSTI-C-106). inspect:msti-store-file-lengths (checks.md): every production file of the store's module folder is at
// most value:msti.source.max_lines lines (blank and comment lines included), and registration, the orphan sweep and the
// file layout are each a file of their own, named as the seam plan names them (media-registration.ts, orphan-sweep.ts,
// media-layout.ts; MSTI-SF-2). On base `media-store.ts` is over the limit and none of the three exists.
//
// Run: npx tsx --test src/media/test/integrity/msti-store-lengths.test.ts
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

/** `value:msti.source.max_lines` (common.md). */
const MAX_LINES = 300
const STORE = fileURLToPath(new URL('../../store/', import.meta.url))
const OWN_PARTS = { registration: 'media-registration.ts', 'orphan sweep': 'orphan-sweep.ts', 'file layout': 'media-layout.ts' }

function lineCount(file: string): number {
  const text = readFileSync(join(STORE, file), 'utf8')
  return text.endsWith('\n') ? text.split('\n').length - 1 : text.split('\n').length
}

test('MSTI-C-001.4 inspect:msti-store-file-lengths every production file of the media store is at most value:msti.source.max_lines lines', () => {
  const files = readdirSync(STORE).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
  const over = files.map((file) => ({ file, lines: lineCount(file) })).filter((entry) => entry.lines > MAX_LINES)
  assert.deepEqual(over, [], `files over ${MAX_LINES} lines`)
})

test('MSTI-C-001.4 inspect:msti-store-file-lengths registration, the orphan sweep and the file layout are each a file of their own', () => {
  const missing = Object.entries(OWN_PARTS).filter(([, file]) => !existsSync(join(STORE, file)))
  assert.deepEqual(missing, [], 'each part has its own file in src/media/store/')
})
