// The stream driver's and relay driver's page-like connection (checks.md, Harness): a stand-in for hono's SSE stream
// that records every write, can be ended by the page (aborted or closed, so writes after it fail), can fail its next
// write while it stays open, and can hold its writes while the reader has stopped. It exposes `aborted` and `closed`
// as hono's `SSEStreamingApi` does (ERRS-C-106: a write to a page that has gone is told from any other failure).

export interface StreamWrite {
  event: string | null
  data: string
}

export class ScriptedStream {
  aborted = false
  closed = false
  /** Every write that succeeded, in order: SSE messages with their event, comment writes with event null. */
  readonly written: StreamWrite[] = []
  /** Every write attempted, successful or not. */
  attempts = 0
  private failures: string[] = []
  private held: (() => void)[] = []
  private isReaderStopped = false

  /** The page leaves: hono marks the stream aborted (or closed) and every later write fails. */
  leave(how: 'aborted' | 'closed'): void {
    if (how === 'aborted') this.aborted = true
    else this.closed = true
    this.releaseHeld()
  }

  /** The next write fails with `message` while the stream stays open. */
  failNextWrite(message = 'errs forced write failure'): void {
    this.failures.push(message)
  }

  /** Writes wait until `resumeReader`. */
  stopReader(): void {
    this.isReaderStopped = true
  }

  resumeReader(): void {
    this.isReaderStopped = false
    this.releaseHeld()
  }

  writeSSE(message: { event?: string; data: string }): Promise<void> {
    return this.attempt({ event: message.event ?? null, data: message.data })
  }

  async write(text: string): Promise<ScriptedStream> {
    await this.attempt({ event: null, data: text })
    return this
  }

  /** The data of every successful message with event `event`. */
  dataOf(event: string): string[] {
    return this.written.filter((w) => w.event === event).map((w) => w.data)
  }

  private async attempt(write: StreamWrite): Promise<void> {
    this.attempts++
    if (this.isReaderStopped && !this.isGone()) await new Promise<void>((resolve) => this.held.push(resolve))
    if (this.isGone()) throw new Error('errs stream: the page has gone')
    const failure = this.failures.shift()
    if (failure !== undefined) throw new Error(failure)
    this.written.push(write)
  }

  private isGone(): boolean {
    return this.aborted || this.closed
  }

  private releaseHeld(): void {
    const held = this.held
    this.held = []
    for (const resume of held) resume()
  }
}
