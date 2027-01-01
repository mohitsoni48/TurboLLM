// Replace a small state file without ever exposing a half-written one: write a temp file of this
// process's own, then rename it over the target. A crash mid-write leaves the previous file whole
// (and at worst a stray temp file) instead of truncated JSON that a reader's catch treats as empty.
import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const RENAME_ATTEMPTS = 5
const RENAME_RETRY_MS = 20
const TRANSIENT_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])

export function writeFileAtomicSync(path: string, data: string | Uint8Array, options: { mode?: number } = {}): void {
  // Per-pid name: two processes saving the same file never share (and clobber) one temp file.
  const tmp = `${path}.${process.pid}.tmp`
  // A mode applies only to a file the write creates, so one left under this pid is removed first.
  rmSync(tmp, { force: true })
  try {
    writeFileSync(tmp, data, options)
    renameWithRetry(tmp, path)
  } catch (e) {
    try { rmSync(tmp, { force: true }) } catch { /* best-effort */ }
    throw e
  }
}

/** writeFileAtomicSync for state that must survive a power loss as well as a kill (the download list and provenance,
 *  downloads-safety DLSF-C-102): one writer's fixed `<path>.tmp`, so a temp file a kill left behind is replaced by the
 *  next write, flushed to disk before the rename, and the folder synced after it. */
export function writeFileDurablySync(path: string, data: string): void {
  const tmp = `${path}.tmp`
  try {
    const fd = openSync(tmp, 'w')
    try {
      writeFileSync(fd, data)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(tmp, path)
  } catch (e) {
    rmSync(tmp, { force: true })
    throw e
  }
  syncFolder(dirname(path))
}

/** Best effort: Windows cannot open a folder this way, and the file is already in place. */
function syncFolder(folder: string): void {
  let fd: number | undefined
  try {
    fd = openSync(folder, 'r')
    fsyncSync(fd)
  } catch {
    // Unsupported on this platform; the rename has happened either way.
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** On Windows a rename over a file another process (a virus scanner, a reader) briefly holds open
 *  fails with EPERM/EBUSY; it clears within milliseconds. */
function renameWithRetry(from: string, to: string): void {
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(from, to)
      return
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (attempt >= RENAME_ATTEMPTS || !code || !TRANSIENT_RENAME_CODES.has(code)) throw e
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RENAME_RETRY_MS)
    }
  }
}
