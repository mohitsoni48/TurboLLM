// A browser's GET of a transfer address, read as it streams (checks.md contract:dlsf-forwarded-resume and
// contract:dlsf-forwarded-stall: `abort_after_bytes`, `stream: true`, `received_at_least`, `ended`). Unlike
// GalleryClient.transfer, which reads the whole body, it shows the bytes received so far, whether the response has
// ended and how, and can stop reading after a byte count as a browser whose download is interrupted does. A transfer
// address is read with no credential (its token is the credential); other reads may present a bearer token.
import { until } from './forward-wait'

export interface TransferOutcome {
  /** The answer's status, or null when F never answered. */
  status: number | null
  headers: Headers | null
  bytes: Buffer
  /** The body reached its end as the server sent it (not cut, not abandoned by the reader). */
  endedCleanly: boolean
  /** Why it did not end cleanly, or null. */
  failure: string | null
}

export interface TransferAsk {
  /** A bearer token to present (a Turbo Link token on the façade); none for a transfer address. */
  bearer?: string
  range?: string
  ifRange?: string
  /** Stop reading (abort the request) once this many bytes arrived, keeping exactly that many. */
  abortAfterBytes?: number
  /** The longest the whole read may take in real time. */
  deadlineMs?: number
}

const DEFAULT_DEADLINE_MS = 120_000

export class TransferReading {
  status: number | null = null
  headers: Headers | null = null
  received = 0
  ended = false
  readonly outcome: Promise<TransferOutcome>
  private readonly chunks: Buffer[] = []
  private readonly controller = new AbortController()

  private constructor(origin: string, address: string, ask: TransferAsk) {
    this.outcome = this.read(origin, address, ask)
  }

  /** Starts the GET of `address` (a path such as `/api/v1/media-transfer/<token>`) on `origin`. */
  static start(origin: string, address: string, ask: TransferAsk = {}): TransferReading {
    return new TransferReading(origin, address, ask)
  }

  /** Reads `address` to its end (or its cut) and answers the outcome. */
  static fetch(origin: string, address: string, ask: TransferAsk = {}): Promise<TransferOutcome> {
    return TransferReading.start(origin, address, ask).outcome
  }

  /** Stops reading, as a browser whose download is cancelled. */
  abort(): void {
    this.controller.abort(new Error('the reader abandoned the transfer'))
  }

  waitForReceived(bytes: number, what: string, deadlineMs = 30_000): Promise<true> {
    return until(() => (this.received >= bytes ? true : this.failIfEnded(what)), what, deadlineMs)
  }

  private failIfEnded(what: string): undefined {
    if (this.ended) throw new Error(`the transfer ended after ${this.received} bytes before ${what}`)
    return undefined
  }

  private async read(origin: string, address: string, ask: TransferAsk): Promise<TransferOutcome> {
    const headers: Record<string, string> = {}
    if (ask.bearer !== undefined) headers.authorization = `Bearer ${ask.bearer}`
    if (ask.range !== undefined) headers.range = ask.range
    if (ask.ifRange !== undefined) headers['if-range'] = ask.ifRange
    const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(ask.deadlineMs ?? DEFAULT_DEADLINE_MS)])
    let endedCleanly = false
    let failure: string | null = null
    try {
      const target = new URL(address, origin)
      const res = await fetch(target, { headers, signal })
      this.status = res.status
      this.headers = res.headers
      endedCleanly = await this.drain(res, ask.abortAfterBytes)
      if (!endedCleanly) failure = 'aborted after the asked byte count'
    } catch (error) {
      failure = error instanceof Error ? `${error.name}: ${error.message}${causeOf(error)}` : String(error)
    }
    this.ended = true
    return { status: this.status, headers: this.headers, bytes: Buffer.concat(this.chunks), endedCleanly, failure }
  }

  /** Reads the body; answers true when it ended as sent, false when the reader stopped at `abortAfter`. */
  private async drain(res: Response, abortAfter: number | undefined): Promise<boolean> {
    if (!res.body) return true
    const reader = res.body.getReader()
    for (;;) {
      const next = await reader.read()
      if (next.done) return true
      const kept = abortAfter === undefined ? next.value : next.value.subarray(0, abortAfter - this.received)
      this.chunks.push(Buffer.from(kept))
      this.received += kept.length
      if (abortAfter !== undefined && this.received >= abortAfter) {
        await reader.cancel()
        this.abort()
        return false
      }
    }
  }
}

function causeOf(error: Error): string {
  return error.cause instanceof Error ? ` (${error.cause.message})` : ''
}
