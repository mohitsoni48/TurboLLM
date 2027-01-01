// How a verified .part takes its final name without ever replacing a file in its place (DLSF-C-020, DLSF-C-101): the
// destination is made a second name of the .part by an operation that fails when the name exists at that moment, then
// the .part's name is removed, so no check-then-replace window remains. Where the file system cannot make a second
// name (FAT and exFAT, some network shares), an empty file takes the name exclusively and the .part is renamed over
// it (owner decision SF-5). A destination that is already the .part's own file is a finish a crash interrupted
// between the two steps (owner decision SF-6).
import { closeSync, linkSync, openSync, renameSync, statSync, unlinkSync } from 'node:fs'

/** What taking the name found: `taken`, or `occupied` by a file that is not the download's own. */
export type FinalName = 'taken' | 'occupied'

/** Errors of a hard link that say something about the paths. Any other reads as "no hard links here": volumes and
 *  systems disagree on the code (EPERM, ENOTSUP; Android EACCES; Windows on exFAT EISDIR). A folder that may not be
 *  written at all still fails, at the exclusive create. */
const NOT_ABOUT_LINKS = new Set(['EEXIST', 'ENOENT'])

export function takeFinalName(part: string, dest: string): FinalName {
  try {
    linkSync(part, dest)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EEXIST') return sameFile(part, dest) ? dropPartName(part) : 'occupied'
    if (code !== undefined && !NOT_ABOUT_LINKS.has(code)) return takeWithPlaceholder(part, dest)
    throw error
  }
  return dropPartName(part)
}

/** The destination name held by an empty file created only if the name is free, then the .part renamed over it. */
function takeWithPlaceholder(part: string, dest: string): FinalName {
  let placeholder: number
  try {
    placeholder = openSync(dest, 'wx')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return 'occupied'
    throw error
  }
  closeSync(placeholder)
  try {
    renameSync(part, dest)
  } catch (error) {
    // The empty file is this download's own: left there, it would read as a file the user put in its place.
    unlinkSync(dest)
    throw error
  }
  return 'taken'
}

function dropPartName(part: string): FinalName {
  unlinkSync(part)
  return 'taken'
}

/** True when both names are one file (same device and file number). */
function sameFile(a: string, b: string): boolean {
  const first = statSync(a, { bigint: true })
  const second = statSync(b, { bigint: true })
  return first.dev === second.dev && first.ino === second.ino
}
