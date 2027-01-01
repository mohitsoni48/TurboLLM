// The log rule of error surfacing (ERRS-C-101, ERRS-W-001) as the checks judge it: vector judge `errs_warn_lines`
// (specs/error-surfacing/validation/vectors/errs_warn_lines.json, reference tools/reference/errs_warn_lines.py) over
// the lines of the one shared daemon log capture (test-support TSUP-C-034, `captureDaemonLog`), whose entries carry
// each line's stream and level (ERRS-W-001.3). No suite of this feature keeps a capture of its own.
import assert from 'node:assert/strict'
import type { LogCapture, LogEntry } from '../../../media/test/test-support/jobs-capture'

/** The planted secrets of checks.md, Harness: none may appear in any line written around a forced failure. */
export const PLANTED = {
  token: 'errs-secret-token-7f3a',
  prompt: 'errs-secret-prompt-91c2',
  content: 'errs-secret-content-4d8e',
  key: 'errs-secret-key-2b6f',
} as const

export const PLANTED_TEXTS: readonly string[] = Object.values(PLANTED)

export type LineSource = 'daemon_stderr' | 'daemon_stdout' | 'browser_console'

/** One captured line as the judge reads it. */
export interface JudgedLine {
  source: LineSource
  level: string
  text: string
}

export interface WarnLineExpectation {
  source: LineSource
  count: number
  /** Texts the site's line contains: its component, what was being done, the error's message or code. */
  names: readonly string[]
  /** Texts no line at all may contain: the planted secrets. */
  forbidden: readonly string[]
  /** Texts only the site's own lines may not contain, such as the model name in a restore skip line (ERRS-C-001.11),
   *  which the reload's announce and outcome lines around it do name (MGEN-C-036.5, MGEN-C-116). */
  forbidden_in_site_lines?: readonly string[]
}

export type WarnLineViolation = 'count_mismatch' | 'wrong_channel' | 'leak' | 'site_line_names'

/** The daemon's lines as the judge reads them: stream as source, the console method as level. The test runner's own
 *  binary report frames, which a test file run under `--test` writes to the same stdout, are not daemon lines. */
export function daemonLines(entries: readonly LogEntry[]): JudgedLine[] {
  return entries
    .filter((entry) => !isTestRunnerFrame(entry))
    .map((entry) => ({ source: entry.stream === 'stderr' ? 'daemon_stderr' : 'daemon_stdout', level: entry.level, text: entry.text }))
}

function isTestRunnerFrame(entry: LogEntry): boolean {
  return entry.level === 'write' && (entry.text.includes('\u0000') || entry.text.includes('\uFFFD'))
}

/** `errs_warn_lines`: the site's lines are those containing every name; exactly `count` of them are warn-level at the
 *  expected source, none elsewhere, no line at all contains a `forbidden` text and no site line contains a
 *  `forbidden_in_site_lines` text. */
export function judgeWarnLines(lines: readonly JudgedLine[], expect: WarnLineExpectation): WarnLineViolation[] {
  const siteLines = lines.filter((line) => expect.names.every((name) => line.text.includes(name)))
  const onChannel = siteLines.filter((line) => line.source === expect.source && line.level === 'warn')
  const violations = new Set<WarnLineViolation>()
  if (onChannel.length !== expect.count) violations.add('count_mismatch')
  if (onChannel.length !== siteLines.length) violations.add('wrong_channel')
  if (containsAny(lines, expect.forbidden)) violations.add('leak')
  if (containsAny(siteLines, expect.forbidden_in_site_lines ?? [])) violations.add('site_line_names')
  return [...violations].sort()
}

function containsAny(lines: readonly JudgedLine[], texts: readonly string[]): boolean {
  return lines.some((line) => texts.some((text) => line.text.includes(text)))
}

/** What a site's check names on top of the shared rule. The planted secrets are always forbidden in every line;
 *  `forbidden` adds secrets of the site's own (a pairing token) to them, never replaces them. */
export type DaemonWarnLineExpectation = Pick<WarnLineExpectation, 'count' | 'names'> & {
  forbidden?: readonly string[]
  forbiddenInSiteLines?: readonly string[]
}

/** Fails naming `what` and every captured line when the daemon's log breaks the rule for one site. */
export function assertDaemonWarnLines(capture: LogCapture, what: string, expect: DaemonWarnLineExpectation): void {
  const lines = daemonLines(capture.entries)
  const judged: WarnLineExpectation = {
    source: 'daemon_stderr',
    count: expect.count,
    names: expect.names,
    forbidden: [...PLANTED_TEXTS, ...(expect.forbidden ?? [])],
    forbidden_in_site_lines: expect.forbiddenInSiteLines ?? [],
  }
  const violations = judgeWarnLines(lines, judged)
  assert.deepEqual(violations, [], `${what}: errs_warn_lines ${JSON.stringify(judged)} found ${violations.join(', ')}; captured:\n${describe(lines)}`)
}

/** The daemon's warn-level lines on standard error containing every one of `names`. */
export function warnLinesNaming(capture: LogCapture, names: readonly string[]): string[] {
  return daemonLines(capture.entries)
    .filter((line) => line.source === 'daemon_stderr' && line.level === 'warn' && names.every((name) => line.text.includes(name)))
    .map((line) => line.text)
}

/** Fails when any captured daemon line holds a planted secret (ERRS-C-101.2). */
export function assertNoPlantedSecret(capture: LogCapture, what: string, extra: readonly string[] = []): void {
  const lines = daemonLines(capture.entries)
  const leaks = lines.filter((line) => [...PLANTED_TEXTS, ...extra].some((secret) => line.text.includes(secret)))
  assert.deepEqual(leaks, [], `${what}: lines holding a planted secret`)
}

function describe(lines: readonly JudgedLine[]): string {
  return lines.map((line) => `  ${line.source}/${line.level}: ${line.text}`).join('\n') || '  (none)'
}
