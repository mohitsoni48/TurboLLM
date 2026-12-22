// The daemon log during a check, with the time each line was written, and its verdict lines read back (plan section 2,
// `judge-log.ts`: `[media] nsfw verdict media=<id> verdict=<v> reason=<r> classifier=<version> duration_ms=<n>`).
// Only the process's stdout and stderr are wrapped: the console writes through them, so each line is seen once.
// The worker log of checks.md takes its verdict writes from these lines.

export interface LoggedLine {
  at: number
  text: string
}

export interface VerdictLine {
  at: number
  mediaId: string
  verdict: string
  reason: string
  classifier: string
  durationMs: number
  text: string
}

const VERDICT_LINE = /\[media\] nsfw verdict media=(\S+) verdict=(\S+) reason=(\S*) classifier=(\S+) duration_ms=(\d+)/

export class DaemonLogCapture {
  readonly lines: LoggedLine[] = []
  private readonly restoreStreams: () => void

  private constructor() {
    const streams = [process.stdout, process.stderr]
    const before = streams.map((stream) => stream.write)
    streams.forEach((stream, index) => {
      const write = before[index]
      stream.write = ((chunk: unknown, ...rest: unknown[]) => {
        const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8')
        for (const line of text.split('\n')) if (line.trim()) this.lines.push({ at: Date.now(), text: line })
        return (write as (...args: unknown[]) => boolean).call(stream, chunk, ...rest)
      }) as typeof stream.write
    })
    this.restoreStreams = () => {
      streams.forEach((stream, index) => {
        stream.write = before[index]
      })
    }
  }

  /** Starts capturing; the caller restores in `t.after` or `finally`. */
  static start(): DaemonLogCapture {
    return new DaemonLogCapture()
  }

  restore(): void {
    this.restoreStreams()
  }

  /** Every line that reads as a judging line (it names the nsfw judge). */
  judgingLines(): LoggedLine[] {
    return this.lines.filter((line) => /\bnsfw\b/.test(line.text))
  }

  verdictLines(): VerdictLine[] {
    return this.lines.flatMap((line) => {
      const match = VERDICT_LINE.exec(line.text)
      if (!match) return []
      return [{ at: line.at, mediaId: match[1], verdict: match[2], reason: match[3], classifier: match[4], durationMs: Number(match[5]), text: line.text }]
    })
  }

  verdictLinesOf(mediaId: string): VerdictLine[] {
    return this.verdictLines().filter((line) => line.mediaId === mediaId)
  }
}
