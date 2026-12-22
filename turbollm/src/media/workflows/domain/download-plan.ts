// What an accepted download confirmation starts (MGWF-C-021, MGWF-C-022, MGWF-C-107): files ComfyUI lists or a
// queued or downloading download already targets are skipped; a repeated key adds nothing; the set starts only when
// the disk rule holds for its bytes plus every unfinished download on the volume.
import { fitsOnDisk, remainingBytes, type UnfinishedDownload } from './start-guard'

export interface ConfirmedFile {
  name: string
  folderKind: string
  bytes: number
}

export type ConfirmationResult = { started: string[] } | { started: []; repeat: true } | { started: []; refused: 'insufficient_disk' }

export interface DownloadPlanRequest {
  freeBytes: number | null
  present: readonly string[]
  unfinished: readonly UnfinishedDownload[]
  confirmations: readonly { key: string; files: readonly ConfirmedFile[] }[]
}

export function planDownloads(request: DownloadPlanRequest): { results: ConfirmationResult[] } {
  const unfinished = [...request.unfinished]
  const acceptedKeys = new Set<string>()
  const results: ConfirmationResult[] = []
  for (const confirmation of request.confirmations) {
    if (acceptedKeys.has(confirmation.key)) {
      results.push({ started: [], repeat: true })
      continue
    }
    const wanted = filesToFetch(confirmation.files, new Set(request.present), unfinished)
    if (!fitsOnDisk(request.freeBytes, remainingBytes(wanted) + remainingBytes(unfinished))) {
      results.push({ started: [], refused: 'insufficient_disk' })
      continue
    }
    acceptedKeys.add(confirmation.key)
    unfinished.push(...wanted.map((file) => ({ dest: file.dest, remaining: file.remaining, state: 'queued' as const })))
    results.push({ started: wanted.map((file) => file.name) })
  }
  return { results }
}

/** The files of a set still to fetch: not listed by ComfyUI and not targeted by a queued or downloading download. */
export function filesToFetch(
  files: readonly ConfirmedFile[],
  present: ReadonlySet<string>,
  unfinished: readonly UnfinishedDownload[],
): { name: string; dest: string; remaining: number }[] {
  const targeted = new Set(unfinished.filter((d) => d.state === 'queued' || d.state === 'downloading').map((d) => d.dest))
  const wanted = new Map<string, { name: string; dest: string; remaining: number }>()
  for (const file of files) {
    const dest = `${file.folderKind}/${file.name}`
    if (!present.has(dest) && !targeted.has(dest)) wanted.set(dest, { name: file.name, dest, remaining: file.bytes })
  }
  return [...wanted.values()]
}
