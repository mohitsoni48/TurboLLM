// Writing an engine zip's selected files into an install folder (zip-install.ts): the flat layout's link copies, the
// total cap over what is written, and the streamed unpack from the archive file (downloads-safety DLSF-C-107), so the
// daemon's memory does not grow with the archive.
import { chmodSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { ZipSelection } from './zip-install'
import { assertWithinTotalCap, readLinkText, unpackMember, type ZipEntry, type ZipSource } from './zip-reader'

/** A member's file name: the last step of its archive path, either separator. */
export function baseOf(name: string): string {
  return name.replace(/\\/g, '/').split('/').pop() ?? name
}

/** Resolve a symlink member to the real member its (validated) link text points at within
 *  the flat selection, following chains and refusing cycles. Null when the selection
 *  doesn't carry the target, or the link text is over the link cap (DLSF-C-043). */
function followLink(source: ZipSource, selection: ZipSelection, link: ZipEntry, depth: number): ZipEntry | null {
  if (depth > 8) return null
  const text = readLinkText(source, link)
  const target = text === null ? undefined : selection.files.get(baseOf(text).toLowerCase())
  if (!target || target === link) return null
  return target.symlink ? followLink(source, selection, target, depth + 1) : target
}

/** What a selection writes: its regular members, and each link with the member it is written as a copy of. Every
 *  write counts toward the total cap, checked here, before any member is unpacked. */
export function selectionWrites(source: ZipSource, selection: ZipSelection): { regular: ZipEntry[]; copies: Array<[ZipEntry, ZipEntry]> } {
  const copies: Array<[ZipEntry, ZipEntry]> = []
  for (const entry of selection.files.values()) {
    const target = entry.symlink ? followLink(source, selection, entry, 0) : null
    if (target) copies.push([entry, target])
  }
  const regular = [...selection.files.values()].filter((e) => !e.symlink)
  assertWithinTotalCap([...regular, ...copies.map(([, target]) => target)])
  return { regular, copies }
}

/** Gives the extracted server binary the exec bit on POSIX (zips made on Windows carry no mode bits). */
export function makeExecutable(binPath: string): void {
  if (process.platform === 'win32') return
  try {
    chmodSync(binPath, 0o755)
  } catch {
    // best-effort — some filesystems reject chmod; the probe surfaces a real error then
  }
}

/** extractZipFiles for an archive file: each member streams into its output file (DLSF-C-107), so the daemon's
 *  memory does not grow with the archive. The same selection, link copies, cap and checks. */
export async function unpackZipFiles(source: ZipSource, selection: ZipSelection, destDir: string): Promise<string> {
  mkdirSync(destDir, { recursive: true })
  const { regular, copies } = selectionWrites(source, selection)
  for (const entry of regular) await unpackMember(source, entry, join(destDir, baseOf(entry.name)))
  for (const [link, target] of copies) await unpackMember(source, target, join(destDir, baseOf(link.name)))
  const binPath = join(destDir, baseOf(selection.binary.name))
  makeExecutable(binPath)
  return binPath
}
