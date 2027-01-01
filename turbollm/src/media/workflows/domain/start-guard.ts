// The disk rule for model downloads (MGWF-C-022, MGWF-C-107): free space must cover the remaining bytes of every
// unfinished download on the volume (queued, downloading, paused, or failed with its partial file kept), the one
// being judged included, times `value:mgwf.download.disk_margin`. Unreadable free space refuses (SF-30).
import { MGWF_VALUES } from './values'

export type UnfinishedState = 'queued' | 'downloading' | 'paused' | 'failed_partial'

export interface UnfinishedDownload {
  dest: string
  remaining: number
  state: UnfinishedState
}

export type StartDecision = { proceeds: true } | { proceeds: false; message: 'mgwf.download.insufficient_disk' }

export function mayStart(request: { freeBytes: number | null; unfinished: readonly UnfinishedDownload[]; file: string }): StartDecision {
  if (fitsOnDisk(request.freeBytes, remainingBytes(request.unfinished))) return { proceeds: true }
  return { proceeds: false, message: 'mgwf.download.insufficient_disk' }
}

/** Whether `bytesToWrite` fits in `freeBytes` with the margin; integer arithmetic so a boundary byte is not lost. */
export function fitsOnDisk(freeBytes: number | null, bytesToWrite: number): boolean {
  if (freeBytes === null) return false
  return freeBytes * 10 >= bytesToWrite * Math.round(MGWF_VALUES.diskMargin * 10)
}

/** The bytes the margin rule asks for: `bytesToWrite` times the margin, rounded up. */
export function bytesNeeded(bytesToWrite: number): number {
  return Math.ceil((bytesToWrite * Math.round(MGWF_VALUES.diskMargin * 10)) / 10)
}

export function remainingBytes(unfinished: readonly { remaining: number }[]): number {
  return unfinished.reduce((sum, download) => sum + download.remaining, 0)
}
