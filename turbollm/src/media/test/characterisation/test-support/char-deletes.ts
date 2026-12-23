// What the delete characterisation checks share: notice counts per item, the shipped orphan grace period, and
// media-generation/gallery's `import-bomb-lying.turbollm-chat.zip`, written once per test process by the gallery's
// generator (three 1.5 GiB entries whose directory declares 1 MiB each, so two register before the third crosses
// `value:mggl.import.max_bytes`).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpDir } from '../../../../test-support/tmp'
import type { EventLog } from '../../test-support/event-log'

/** The orphan sweep's shipped grace period (chat/attachment-janitor.ts DEFAULT_GRACE_MS, one hour). */
export const SHIPPED_GRACE_MS = 60 * 60_000

/** How long a check waits for a notice that must not come, once the notices it expects have arrived. */
export const NOTICE_WINDOW_MS = 1_000

const GALLERY_TOOLS = fileURLToPath(new URL('../../../../../../tools/reference/', import.meta.url))
const BOMB_NAME = 'import-bomb-lying.turbollm-chat.zip'
const GENERATOR_DEADLINE_MS = 300_000
const WRITE_LYING_BOMB = [
  'import sys',
  'from pathlib import Path',
  'import mggl_fixtures as f',
  'path = Path(sys.argv[1])',
  'f.write_bomb(path, f.BOMB_ENTRY_BYTES)',
  'f.rewrite_declared_sizes(path, f.MiB)',
].join('\n')

const IMPORT_DEADLINE_MS = 300_000

const written = new Map<'bomb', string>()

/** How many `media.deleted` notices named each of `ids`, leaving out the IDs none named. */
export function deletedNotices(events: EventLog, ids: string[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const notice of events.named('media.deleted')) {
    const id = String(notice.data.id)
    if (ids.includes(id)) counts[id] = (counts[id] ?? 0) + 1
  }
  return counts
}

/** The bytes of `import-bomb-lying.turbollm-chat.zip` (a few MiB on disk). */
export function lyingBombArchive(): Buffer {
  let path = written.get('bomb')
  if (!path) {
    path = join(tmpDir('msti-bomb-'), BOMB_NAME)
    const run = spawnSync('python3', ['-B', '-c', WRITE_LYING_BOMB, path], { cwd: GALLERY_TOOLS, encoding: 'utf8', timeout: GENERATOR_DEADLINE_MS })
    assert.equal(run.status, 0, `tools/reference/mggl_fixtures.py could not write ${BOMB_NAME}: ${run.stderr}`)
    written.set('bomb', path)
  }
  return readFileSync(path)
}

/** POSTs `archive` to the chat import route as the owner and answers its status and body as soon as the daemon answers,
 *  even when it answers before reading the whole upload (an import refused part way). */
export function postImport(origin: string, archive: Buffer): Promise<{ status: number; body: { error?: { category?: string } } }> {
  return new Promise((resolve, reject) => {
    const req = request(`${origin}/api/v1/conversations/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/zip', 'content-length': archive.length },
      signal: AbortSignal.timeout(IMPORT_DEADLINE_MS),
    })
    req.once('response', (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.once('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') }))
      res.once('error', reject)
    })
    req.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ECONNRESET' && error.code !== 'EPIPE') reject(error)
    })
    req.end(archive)
  })
}
