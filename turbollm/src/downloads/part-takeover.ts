// What a new row may take over from a .part already on disk (DLSF-C-004, DLSF-C-008). A row resumes any .part it
// finds, and a new row for a file a failed row is still listed for had no validator or full length of its own: its
// bare Range took any 206, so a file changed upstream since the failure was spliced onto the old prefix. The .part is
// kept only under the checks Resume of the errored rows would apply: every errored row for this file has one URL, one
// strong validator, one full length and one file version, and the new row wants the same SHA-256 (or none). Their URL
// is the new row's, or, for a Hugging Face file with the new row's SHA-256, the same file of the repo at another
// revision (a repo row names the commit its branch was at when it was queued). Anything else says nothing about which
// bytes the .part holds, so it is removed and the new row starts from byte 0. Decided when the row is created, not
// when it starts: a row left queued comes back from a restart as paused and resumes from whatever .part it finds.
import { existsSync, rmSync } from 'node:fs'
import { sameDest } from './destinations'
import type { DownloadRecord, FileVersion, RowTarget } from './download-types'
import { sameHfFile } from './hf-addresses'
import { sameFileVersion } from './resume-reply'

export interface TakenOver {
  url: string
  validator: string
  fileVersion?: FileVersion
  total: number
}

export function takeOverPart(rows: Iterable<DownloadRecord>, t: RowTarget): TakenOver | undefined {
  const part = `${t.dest}.part`
  if (!existsSync(part)) return undefined
  const errored = [...rows].filter((r) => r.status === 'error' && sameDest(r.dest, t.dest))
  const first = errored[0]
  if (first?.validator !== undefined && sameSource(first, t) && errored.every((r) => agrees(r, first, t)) && (t.total <= 0 || first.total <= 0 || t.total === first.total)) {
    return { url: first.url, validator: first.validator, fileVersion: first.fileVersion, total: t.total > 0 ? t.total : first.total }
  }
  rmSync(part, { force: true })
  for (const r of errored) r.received = 0 // their Resume starts from byte 0 now too
  return undefined
}

function sameSource(first: DownloadRecord, t: RowTarget): boolean {
  return first.url === t.url || (t.sha256 !== undefined && first.sha256 === t.sha256 && sameHfFile(first.url, t.url))
}

function agrees(r: DownloadRecord, first: DownloadRecord, t: RowTarget): boolean {
  return (
    r.url === first.url &&
    r.validator === first.validator &&
    r.total === first.total &&
    sameFileVersion(r.fileVersion, first.fileVersion) &&
    (t.sha256 === undefined || r.sha256 === t.sha256)
  )
}
