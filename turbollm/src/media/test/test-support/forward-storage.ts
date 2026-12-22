// The harness's storage probe (checks.md, Harness) for the link-pair flows: every file under a daemon's data
// directory with its size and SHA-256, so a test can show that F holds no copy of a forwarded item's bytes (no file of
// that size or hash) and that a refused registration left nothing new behind, temporary files included.
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

export interface StoredFile {
  /** Path relative to the probed directory. */
  path: string
  size: number
  sha256: string
}

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Every regular file under `root`, recursively (none when it does not exist). */
export function filesUnder(root: string): StoredFile[] {
  if (!existsSync(root)) return []
  const files: StoredFile[] = []
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) visit(full)
      else if (entry.isFile()) files.push({ path: relative(root, full), size: statSync(full).size, sha256: sha256(readFileSync(full)) })
    }
  }
  visit(root)
  return files
}

/** The daemon's own databases, journals, config and logs, whose size says nothing about media. */
const BOOKKEEPING = /\.(db|sqlite|sqlite3|json|jsonl|log)(-wal|-shm|-journal)?$/

/** Files under `root` that hold `bytes` (same SHA-256), or that have their exact size and are not the daemon's
 *  bookkeeping (checks.md: "no file of that size or hash"). */
export function copiesOf(root: string, bytes: Uint8Array): StoredFile[] {
  const hash = sha256(bytes)
  return filesUnder(root).filter((f) => f.sha256 === hash || (f.size === bytes.length && !isBookkeeping(f.path)))
}

/** Whether `path` is one of the daemon's own databases, journals, config, caches or logs rather than media or an import. */
export function isBookkeeping(path: string): boolean {
  return BOOKKEEPING.test(path)
}

/** Paths under `root` that are not in `before`. */
export function newFiles(root: string, before: readonly StoredFile[]): string[] {
  const known = new Set(before.map((f) => f.path))
  return filesUnder(root)
    .map((f) => f.path)
    .filter((path) => !known.has(path))
}
