// The model library rescan a finished chat model file needs (DLSF-C-010): at once when nothing else is queued or
// downloading, else held back to one per RESCAN_INTERVAL_MS on the manager's clock, the last row to settle running it.
// A rescan that throws is reported naming the last row whose finish requested it (DLSF-C-021.1, DLSF-C-105).
import type { DownloadClock, Warn } from './download-seams'
import { RESCAN_INTERVAL_MS } from './download-types'
import { reportFailure } from './download-warnings'

export class LibraryRescan {
  private timer: unknown = null
  private requestedBy: string | null = null

  constructor(
    private readonly rescan: () => void,
    private readonly clock: DownloadClock,
    private readonly warn: Warn,
  ) {}

  get isHeld(): boolean {
    return this.timer !== null
  }

  /** The row `downloadId` finished; `othersInFlight` holds the rescan back. */
  request(downloadId: string, othersInFlight: boolean): void {
    this.requestedBy = downloadId
    if (!othersInFlight) this.flush()
    else this.timer ??= this.clock.setTimeout(() => this.flush(), RESCAN_INTERVAL_MS)
  }

  flush(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer)
    this.timer = null
    try {
      this.rescan()
    } catch (error) {
      reportFailure(this.warn, { downloadId: this.requestedBy, operation: 'rescan', error })
    }
  }
}
