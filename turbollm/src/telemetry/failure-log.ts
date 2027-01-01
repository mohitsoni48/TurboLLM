// The daemon log of unexpected telemetry failures (CHEF-C-041, CHEF-C-104). Telemetry stays best-effort: a failure is
// never rethrown, an expected one (a missing or unreadable local file, unparseable JSON from disk) keeps its outcome
// silently, and anything else writes one line naming the operation and the error's name and message, at most once per
// operation every value:chef.telemetry.log_interval_s seconds, counted from the last line written. A line holds no
// event payload, machine ID or log text.
import { isExpectedFileError } from '../util/expected-file-errors'

/** value:chef.telemetry.log_interval_s, in milliseconds. */
export const TELEMETRY_LOG_INTERVAL_MS = 60_000

export class TelemetryFailureLog {
  private readonly lastWritten = new Map<string, number>()

  /** @param clock The time now, in milliseconds. @param write Where a line goes (the daemon log). */
  constructor(
    private readonly clock: () => number,
    private readonly write: (line: string) => void,
  ) {}

  /** A failure caught by `operation`: logged unless it is one the operation expects. */
  caught(operation: string, error: unknown): void {
    if (isExpectedTelemetryError(error)) return
    this.unexpected(operation, error)
  }

  /** An unexpected failure of `operation`, logged unless that operation's last line is younger than the interval. */
  unexpected(operation: string, error: unknown): void {
    const now = this.clock()
    const last = this.lastWritten.get(operation)
    if (last !== undefined && now - last < TELEMETRY_LOG_INTERVAL_MS) return
    this.lastWritten.set(operation, now)
    this.write(`[telemetry] ${operation} failed: ${describe(error)}`)
  }
}

/** The daemon's telemetry failure log: the system clock and the daemon log. */
export const telemetryFailures = new TelemetryFailureLog(Date.now, (line) => console.warn(line))

/** A missing, unreadable or gone local file, or unparseable JSON read from one. */
export function isExpectedTelemetryError(error: unknown): boolean {
  return isExpectedFileError(error) || error instanceof SyntaxError
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : `${typeof error}: ${String(error)}`
}
