// The one line a download failure that used to be dropped leaves in the daemon log (DLSF-C-021, DLSF-C-105):
// `[downloads] <download ID> <operation> failed: <reason>`, with no request header, token or source address in it.
import type { Warn } from './download-seams'

export type ReportedOperation = 'rescan' | 'settled observer' | 'partial file removal' | 'download list write' | 'provenance write'

export interface FailureReport {
  /** The row concerned, or null when the failure concerns no one row (the download list). */
  downloadId: string | null
  operation: ReportedOperation
  error: unknown
}

export function reportFailure(warn: Warn, report: FailureReport): void {
  const subject = report.downloadId ? `${report.downloadId} ${report.operation}` : report.operation
  writeLine(warn, `[downloads] ${subject} failed: ${reasonOf(report.error)}`)
}

/** Writes `line`; a log that cannot be written is ignored, so reporting never changes a row (DLSF-C-105). */
export function writeLine(warn: Warn, line: string): void {
  try {
    warn(line)
  } catch {
    // Nothing is left to tell: the log itself failed, and the download's outcome must not depend on it.
  }
}

/** The error's own message up to its first line break. Messages of fs and download errors name local paths and codes,
 *  never a request header or a source address. */
function reasonOf(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.split(/\r?\n/, 1)[0] || 'unknown reason'
}
