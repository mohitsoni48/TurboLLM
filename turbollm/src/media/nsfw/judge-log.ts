// One log line per final verdict (MGNB-C-014.1, MGNB-C-107): the media ID, the verdict, the reason, the classifier
// version and how long judging took. Never a score, a prompt, a path or pixels; nothing goes to telemetry.
import type { JudgedVerdict } from './domain/verdict'

export class JudgeLog {
  constructor(private readonly write: (line: string) => void) {}

  verdict(mediaId: string, judged: JudgedVerdict, durationMs: number): void {
    const duration = Math.max(0, Math.round(durationMs))
    this.write(`[media] nsfw verdict media=${mediaId} verdict=${judged.verdict} reason=${judged.reason ?? ''} classifier=${judged.classifierVersion ?? 'none'} duration_ms=${duration}`)
  }
}
