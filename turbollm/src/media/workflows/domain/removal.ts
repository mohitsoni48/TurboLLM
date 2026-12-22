// Removing the model files TurboLLM downloaded for one mode (MGWF-C-031, MGWF-C-111): offered only for a local
// ComfyUI, while the mode's set is not downloading, when the record holds files for the mode; lists the recorded
// files whose size and modification time still match, each with the other modes that use it.
import type { Mode } from '../../domain/values'

export interface RecordedFile {
  path: string
  bytes: number
  mtimeMs: number
  usedBy: Mode[]
}

export interface ListedFile {
  path: string
  bytes: number
  sharedWith: Mode[]
}

export interface RemovalRequest {
  mode: Mode
  comfyLocal: boolean
  setDownloading: boolean
  record: readonly RecordedFile[]
  disk: Readonly<Record<string, { bytes: number; mtimeMs: number }>>
}

export type RemovalOffer = { offered: false } | { offered: true; listed: ListedFile[]; total: number }

export function removalOffer(request: RemovalRequest): RemovalOffer {
  const mine = request.record.filter((entry) => entry.usedBy.includes(request.mode))
  if (!request.comfyLocal || request.setDownloading || mine.length === 0) return { offered: false }
  const listed = mine
    .filter((entry) => isStillAsDownloaded(entry, request.disk))
    .map((entry) => ({ path: entry.path, bytes: entry.bytes, sharedWith: [...new Set(entry.usedBy)].filter((m) => m !== request.mode).sort() }))
  return { offered: true, listed, total: freedBytes(listed) }
}

export function isStillAsDownloaded(entry: RecordedFile, disk: RemovalRequest['disk']): boolean {
  const found = disk[entry.path]
  return found !== undefined && found.bytes === entry.bytes && found.mtimeMs === entry.mtimeMs
}

export function isRemovalBusy(listed: readonly ListedFile[], jobPaths: readonly string[]): boolean {
  return listed.some((file) => jobPaths.includes(file.path))
}

export function freedBytes(deleted: readonly ListedFile[]): number {
  return deleted.reduce((sum, file) => sum + file.bytes, 0)
}
