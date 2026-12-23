// The two judge vectors of nsfw-blur, ported line by line from tools/reference/mgnb_worker_judge.py and
// tools/reference/mgnb_notice_judge.py. The flows feed captured logs to these judges; each judge's own vector cases fix
// what pass and fail mean (vectors-judges.test.ts). The judging and verdict lines are read from the one daemon log
// capture (jobs-capture.ts captureDaemonLog; plan section 2, `judge-log.ts`:
// `[media] nsfw verdict media=<id> verdict=<v> reason=<r> classifier=<version> duration_ms=<n>`).
import type { LogEntry } from '../../../test/test-support/jobs-capture'

/** One logged line with the time its write was made. */
export interface LoggedLine {
  at: number
  text: string
}

export interface VerdictLine extends LoggedLine {
  mediaId: string
  verdict: string
  reason: string
  classifier: string
  durationMs: number
}

const VERDICT_LINE = /\[media\] nsfw verdict media=(\S+) verdict=(\S+) reason=(\S*) classifier=(\S+) duration_ms=(\d+)/

/** Every non-blank line of the captured writes, each with the time of its write. */
function loggedLines(entries: readonly LogEntry[]): LoggedLine[] {
  return entries.flatMap((entry) =>
    entry.text
      .split('\n')
      .filter((line) => line.trim())
      .map((text) => ({ at: entry.at, text })),
  )
}

/** Every line that reads as a judging line (it names the nsfw judge). */
export function judgingLines(entries: readonly LogEntry[]): LoggedLine[] {
  return loggedLines(entries).filter((line) => /\bnsfw\b/.test(line.text))
}

export function verdictLines(entries: readonly LogEntry[]): VerdictLine[] {
  return loggedLines(entries).flatMap((line) => {
    const match = VERDICT_LINE.exec(line.text)
    if (!match) return []
    return [{ at: line.at, mediaId: match[1], verdict: match[2], reason: match[3], classifier: match[4], durationMs: Number(match[5]), text: line.text }]
  })
}

export function verdictLinesOf(entries: readonly LogEntry[], mediaId: string): VerdictLine[] {
  return verdictLines(entries).filter((line) => line.mediaId === mediaId)
}

export interface JudgeVerdict {
  verdict: 'pass' | 'fail'
  violations: string[]
}

export interface WorkerItem {
  id: string
  created_at: number
  available_ms: number
}

export interface WorkerRun {
  id: string
  start_ms: number
  end_ms: number
}

export interface WorkerWrite {
  id: string
  at_ms: number
  verdict: string
}

/** A judge-worker log of one media host (checks.md, Harness: worker log). */
export interface WorkerLog {
  items: WorkerItem[]
  deleted: Record<string, number>
  wanted: [number, number | null][]
  runs: WorkerRun[]
  writes: WorkerWrite[]
  end_ms: number
}

/** Judges a worker log (MGNB-C-101): overlap, unwanted_start, not_newest, judged_twice, rewritten,
 *  written_after_delete, write_outside_run and left_pending. */
export function judgeWorkerLog(log: WorkerLog): JudgeVerdict {
  const runs = [...log.runs].sort((a, b) => a.start_ms - b.start_ms)
  const violations = new Set([...scheduleViolations(log, runs), ...writeViolations(log, runs)])
  if (isWanted(log.wanted, log.end_ms) && unjudgedItems(log, log.end_ms).size > 0) violations.add('left_pending')
  return verdictOf(violations)
}

function scheduleViolations(log: WorkerLog, runs: WorkerRun[]): Set<string> {
  const violations = new Set<string>()
  const created = new Map(log.items.map((item) => [item.id, item.created_at]))
  if (new Set(runs.map((run) => run.id)).size !== runs.length) violations.add('judged_twice')
  const started = new Set<string>()
  runs.forEach((run, index) => {
    const previous = runs[index - 1]
    if (previous && run.start_ms < previous.end_ms) violations.add('overlap')
    if (!isWanted(log.wanted, run.start_ms)) violations.add('unwanted_start')
    const waiting = [...unjudgedItems(log, run.start_ms)].filter((id) => !started.has(id) && id !== run.id)
    if (waiting.some((other) => (created.get(other) ?? 0) > (created.get(run.id) ?? 0))) violations.add('not_newest')
    started.add(run.id)
  })
  return violations
}

function writeViolations(log: WorkerLog, runs: WorkerRun[]): Set<string> {
  const violations = new Set<string>()
  const written = new Set<string>()
  for (const write of log.writes) {
    if (written.has(write.id)) violations.add('rewritten')
    written.add(write.id)
    const deletedAt = log.deleted[write.id]
    if (deletedAt !== undefined && write.at_ms >= deletedAt) violations.add('written_after_delete')
    if (!runs.some((run) => run.id === write.id && run.start_ms <= write.at_ms && write.at_ms <= run.end_ms)) violations.add('write_outside_run')
  }
  return violations
}

/** Items stored by `atMs`, not deleted by then, with no verdict written by then. */
function unjudgedItems(log: WorkerLog, atMs: number): Set<string> {
  const written = new Set(log.writes.filter((write) => write.at_ms <= atMs).map((write) => write.id))
  return new Set(
    log.items
      .filter((item) => item.available_ms <= atMs && !written.has(item.id) && (log.deleted[item.id] ?? atMs + 1) > atMs)
      .map((item) => item.id),
  )
}

function isWanted(intervals: [number, number | null][], atMs: number): boolean {
  return intervals.some(([start, end]) => start <= atMs && (end === null || atMs < end))
}

export interface NoticeEvent {
  type: 'media.added' | 'media.verdict' | 'media.deleted'
  body: Record<string, unknown> & { id: unknown }
}

const VERDICT_FIELDS = new Set(['id', 'verdict', 'reason'])
const FINAL_VERDICTS = new Set(['safe', 'flagged', 'unchecked'])

/** Judges one subscriber's notices (MGNB-C-102): before_added, after_deleted, repeated, not_final, extra_fields. */
export function judgeNoticeLog(log: { events: NoticeEvent[] }): JudgeVerdict {
  const violations = new Set<string>()
  const added = new Set<unknown>()
  const deleted = new Set<unknown>()
  const judged = new Set<unknown>()
  for (const { type, body } of log.events) {
    if (type === 'media.added') added.add(body.id)
    else if (type === 'media.deleted') deleted.add(body.id)
    else {
      if (!added.has(body.id)) violations.add('before_added')
      if (deleted.has(body.id)) violations.add('after_deleted')
      if (judged.has(body.id)) violations.add('repeated')
      if (!FINAL_VERDICTS.has(String(body.verdict))) violations.add('not_final')
      if (Object.keys(body).some((key) => !VERDICT_FIELDS.has(key))) violations.add('extra_fields')
      judged.add(body.id)
    }
  }
  return verdictOf(violations)
}

function verdictOf(violations: Set<string>): JudgeVerdict {
  return { verdict: violations.size > 0 ? 'fail' : 'pass', violations: [...violations].sort() }
}
