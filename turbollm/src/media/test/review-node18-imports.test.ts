// The Android bundle runs on Node 18, where a named import of an export Node gained later stops the whole bundle from
// loading (review of #447, point 4).
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const SRC = fileURLToPath(new URL('../../', import.meta.url))

/** Exports Node gained after 18 that the daemon uses: read them off the namespace, with a fallback. */
const TOO_NEW = /import\s*\{[^}]*\b(crc32|openAsBlob)\b[^}]*\}\s*from\s*'node:(zlib|fs)'/

test('no source file imports by name an export Node 18 has none of', () => {
  const offenders = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && !file.includes('test') && !file.includes('webdist'))
    .filter((file) => TOO_NEW.test(readFileSync(join(SRC, file), 'utf8')))
  assert.deepEqual(offenders, [])
})
