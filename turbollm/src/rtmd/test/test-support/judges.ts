// TypeScript ports of the route-modules vector judges (tools/reference/rtmd_*.py), each checked against every case of
// its vector file by judges.vectors.test.ts. The tests judge answers through these, never through numbers of their own.
import { isDeepStrictEqual } from 'node:util'
import { rtmdString, rtmdValue } from './rtmd-spec'

// ── rtmd_normalise ──────────────────────────────────────────────────────────────────────────────────────────────────

/** An SSE frame as the corpus records it: an event with its `id` (null when it has none) and parsed data, or a
 *  comment line. */
export type Frame = { event: string; id: string | null; data: unknown } | { comment: string }

export interface Answer {
  status: number
  headers: Record<string, string>
  body?: unknown
  frames?: Frame[]
}

const ID_HEADER = 'x-ext-user-message-id'
const TIME_KEYS = new Set(['ts', 'timestamp'])
const CURSOR_KEYS = new Set(['cursor', 'nextCursor', 'next_cursor'])
const MIN_EMBEDDED_LENGTH = 6

type Kind = 'id' | 'time' | 'cursor' | 'request'

function generatedKind(key: string): Kind | null {
  if (key === 'request_id') return 'request'
  if (key === 'id' || key.endsWith('Id') || key.endsWith('_id')) return 'id'
  if (key.endsWith('At') || key.endsWith('_at') || TIME_KEYS.has(key)) return 'time'
  if (CURSOR_KEYS.has(key)) return 'cursor'
  return null
}

class Placeholders {
  private readonly byKind = new Map<Kind, Map<string, { raw: unknown; name: string }>>()

  placeholder(kind: Kind, raw: unknown): string {
    let seen = this.byKind.get(kind)
    if (!seen) {
      seen = new Map()
      this.byKind.set(kind, seen)
    }
    const key = `${typeof raw}:${String(raw)}`
    let entry = seen.get(key)
    if (!entry) {
      entry = { raw, name: `<${kind}:${seen.size + 1}>` }
      seen.set(key, entry)
    }
    return entry.name
  }

  replaceGenerated(value: unknown, kind: Kind | null = null): unknown {
    if (Array.isArray(value)) return value.map((item) => this.replaceGenerated(item, kind))
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, this.replaceGenerated(item, generatedKind(key))]))
    }
    if (kind === null || value === null || typeof value === 'boolean') return value
    return this.placeholder(kind, value)
  }

  /** (raw text, placeholder) of generated strings long enough to be found inside other strings, longest first. */
  embeddedTexts(): [string, string][] {
    const texts: [string, string][] = []
    for (const seen of this.byKind.values()) {
      for (const { raw, name } of seen.values()) if (typeof raw === 'string' && raw.length >= MIN_EMBEDDED_LENGTH) texts.push([raw, name])
    }
    return stableByLengthDescending(texts)
  }
}

function stableByLengthDescending(pairs: [string, string][]): [string, string][] {
  return pairs.map((pair, index) => ({ pair, index })).sort((a, b) => b.pair[0].length - a.pair[0].length || a.index - b.index).map((x) => x.pair)
}

function mapStrings(value: unknown, replace: (text: string) => string): unknown {
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, replace))
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapStrings(item, replace)]))
  return typeof value === 'string' ? replace(value) : value
}

export interface NormalisedAnswer {
  status: number
  headers: Record<string, string>
  body?: unknown
  frames?: unknown[]
}

/** rtmd_normalise: generated IDs, times, request IDs and cursors as `<kind:n>`; environment texts as their names. */
export function normalise(answer: Answer, environment: Record<string, string> = {}): NormalisedAnswer {
  const placeholders = new Placeholders()
  const normalised: NormalisedAnswer = { status: answer.status, headers: {} }
  if ('body' in answer) normalised.body = placeholders.replaceGenerated(answer.body)
  if (answer.frames) normalised.frames = answer.frames.map((frame) => ('data' in frame ? { ...frame, data: placeholders.replaceGenerated(frame.data) } : { ...frame }))
  for (const [name, value] of Object.entries(answer.headers ?? {})) {
    normalised.headers[name.toLowerCase()] = name.toLowerCase() === ID_HEADER ? placeholders.placeholder('id', value) : value
  }
  const environmentTexts = stableByLengthDescending(Object.entries(environment).map(([name, raw]) => [raw, name]))
  const embedded = [...placeholders.embeddedTexts(), ...environmentTexts]
  return mapStrings(normalised, (text) => embedded.reduce((replaced, [raw, name]) => replaced.split(raw).join(name), text)) as NormalisedAnswer
}

// ── rtmd_replay_judge ───────────────────────────────────────────────────────────────────────────────────────────────

export const FIX_REQUIREMENT = 'RTMD-C-011'
export type ReplayReason = 'equal' | 'listed_change' | 'unlisted_change' | 'change_by_other' | 'listed_change_not_seen'

export interface ReplayVerdict {
  verdict: 'pass' | 'fail'
  reason: ReplayReason
  differences: string[]
}

export interface ReplayInput {
  recorded: Answer
  replayed: Answer
  changedBy: string[]
  environment?: { recorded?: Record<string, string>; replayed?: Record<string, string> }
}

/** rtmd_replay_judge. */
export function replayJudge(input: ReplayInput): ReplayVerdict {
  const recorded = normalise(input.recorded, input.environment?.recorded ?? {})
  const replayed = normalise(input.replayed, input.environment?.replayed ?? {})
  const differences = differingParts(recorded, replayed)
  const reason = judgedReason(input.changedBy, differences.length > 0)
  return { verdict: reason === 'equal' || reason === 'listed_change' ? 'pass' : 'fail', reason, differences }
}

function differingParts(recorded: NormalisedAnswer, replayed: NormalisedAnswer): string[] {
  const parts = (['status', 'body', 'frames'] as const).filter((part) => !isDeepStrictEqual(recorded[part], replayed[part]))
  const names = new Set([...Object.keys(recorded.headers), ...Object.keys(replayed.headers)])
  const headers = [...names].filter((name) => recorded.headers[name] !== replayed.headers[name]).map((name) => `header:${name}`)
  return [...parts, ...headers].sort()
}

function judgedReason(changedBy: string[], isDifferent: boolean): ReplayReason {
  if (changedBy.some((requirement) => requirement !== FIX_REQUIREMENT)) return 'change_by_other'
  if (changedBy.length > 0) return isDifferent ? 'listed_change' : 'listed_change_not_seen'
  return isDifferent ? 'unlisted_change' : 'equal'
}

// ── rtmd_inventory_diff ─────────────────────────────────────────────────────────────────────────────────────────────

export type RoutePair = [string, string]

/** rtmd_inventory_diff. */
export function inventoryDiff(input: { base: RoutePair[]; after: RoutePair[] }): { verdict: 'pass' | 'fail'; added: string[]; removed: string[] } {
  const base = pairCounts(input.base)
  const after = pairCounts(input.after)
  const added = surplus(after, base)
  const removed = surplus(base, after)
  return { verdict: added.length || removed.length ? 'fail' : 'pass', added, removed }
}

function pairCounts(pairs: RoutePair[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const [method, path] of pairs) {
    const key = `${method.toUpperCase()} ${path}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

function surplus(of: Map<string, number>, over: Map<string, number>): string[] {
  const extra: string[] = []
  for (const [key, count] of of) for (let i = 0; i < count - (over.get(key) ?? 0); i++) extra.push(key)
  return extra.sort()
}

// ── rtmd_body_read ──────────────────────────────────────────────────────────────────────────────────────────────────

export type BodyReading = { reading: 'value'; value: unknown } | { reading: 'empty'; value: Record<string, never> } | { reading: 'malformed' } | { reading: 'too_large' }

/** rtmd_body_read. */
export function bodyRead(input: { body: string | null; declaredLength: number | null; cap: number | null }): BodyReading {
  if (isOverCap(input.body, input.declaredLength, input.cap)) return { reading: 'too_large' }
  if (!input.body) return { reading: 'empty', value: {} }
  try {
    return { reading: 'value', value: JSON.parse(input.body) }
  } catch (error) {
    if (error instanceof SyntaxError) return { reading: 'malformed' }
    throw error
  }
}

function isOverCap(body: string | null, declaredLength: number | null, cap: number | null): boolean {
  if (cap === null) return false
  if (declaredLength !== null) return declaredLength > cap
  return body !== null && Buffer.byteLength(body, 'utf8') > cap
}

// ── rtmd_malformed_answer ───────────────────────────────────────────────────────────────────────────────────────────

export type RouteGroupEnvelope = 'chat' | 'code' | 'ext'

/** rtmd_malformed_answer. */
export function malformedAnswer(input: { group: RouteGroupEnvelope; answer: { status: number; body: unknown } }): { verdict: 'pass' | 'fail'; violations: string[] } {
  const violations = new Set<string>(input.answer.status === 400 ? [] : ['status'])
  const body = input.answer.body
  const error = body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as { error?: unknown }).error : undefined
  if (error === null || typeof error !== 'object' || Array.isArray(error)) violations.add('envelope')
  else for (const found of errorViolations(error as Record<string, unknown>, input.group === 'ext')) violations.add(found)
  return { verdict: violations.size ? 'fail' : 'pass', violations: [...violations].sort() }
}

function errorViolations(error: Record<string, unknown>, isExtEnvelope: boolean): string[] {
  const found: string[] = []
  if (error.code !== 'invalid_input') found.push('code')
  if (error.message !== rtmdString('rtmd.error.malformed_json')) found.push('message')
  if (isExtEnvelope && error.type !== 'invalid_request') found.push('type')
  return found
}

// ── rtmd_malformed_placement and rtmd_send_refusal_order ────────────────────────────────────────────────────────────

export const PLACEMENT_ORDER = {
  send: ['conversation_gate', 'body_cap', 'malformed', 'unknown_conversation'],
  continue: ['conversation_gate', 'malformed', 'unknown_conversation'],
  code_session_first: ['code_key_check', 'unknown_session', 'malformed'],
} as const

/** rtmd_malformed_placement. */
export function malformedPlacement(input: { route: keyof typeof PLACEMENT_ORDER; failing: string[] }): { answeredBy: string | null } {
  return { answeredBy: earliest(PLACEMENT_ORDER[input.route], input.failing, `the body read of ${input.route}`) }
}

export const SEND_REFUSAL_ORDER = [
  'body_cap', 'non_string_fields', 'forced_generation', 'field_types', 'reply_mode', 'voice_clips', 'clip_in_images',
  'non_image_attachment', 'empty_message', 'unknown_conversation', 'upstream_refusal', 'model_capability', 'busy_chat',
] as const
export type SendCheck = (typeof SEND_REFUSAL_ORDER)[number]

/** rtmd_send_refusal_order. */
export function sendRefusalOrder(input: { failing: string[] }): { answeredBy: string | null } {
  return { answeredBy: earliest(SEND_REFUSAL_ORDER, input.failing, 'the send') }
}

function earliest(order: readonly string[], failing: string[], where: string): string | null {
  const unknown = failing.filter((check) => !order.includes(check))
  if (unknown.length) throw new Error(`checks ${unknown.sort().join(', ')} are not made around ${where}`)
  return order.find((check) => failing.includes(check)) ?? null
}

// ── rtmd_after_cursor ───────────────────────────────────────────────────────────────────────────────────────────────

const FIRST_EVENT_SEQ = 1
const INVALID_AFTER = { status: 400, code: 'invalid_input', param: 'after' } as const
const AGED_OUT = { status: 409, code: 'replay_window_exceeded' } as const
/** A decimal number as Python's float() reads one (no surrounding text, an optional exponent). */
const DECIMAL = /^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?\s*$/

export type CursorAnswer = { status: 200; firstFrameId: number | null } | typeof INVALID_AFTER | typeof AGED_OUT

/** rtmd_after_cursor. */
export function afterCursor(input: { after: string | null; lastSeq: number; oldestRetained: number }): CursorAnswer {
  const after = cursorNumber(input.after)
  if (after === null) return INVALID_AFTER
  const start = Math.max(after + 1, FIRST_EVENT_SEQ)
  const nextSeq = input.lastSeq + 1
  if (start > nextSeq) return INVALID_AFTER
  if (start === nextSeq) return { status: 200, firstFrameId: null }
  if (start < input.oldestRetained) return AGED_OUT
  return { status: 200, firstFrameId: start }
}

function cursorNumber(text: string | null): number | null {
  if (!text) return 0
  if (!DECIMAL.test(text)) return null
  const number = Number(text)
  return Number.isInteger(number) ? number : null
}

// ── rtmd_side_call_log ──────────────────────────────────────────────────────────────────────────────────────────────

export interface SideCallCapture {
  lines: string[]
  conversationId: string
  kind: 'title' | 'memory'
  errorMessage?: string
  status?: number
  privateTexts: string[]
}

/** rtmd_side_call_log. */
export function sideCallLog(capture: SideCallCapture): { verdict: 'pass' | 'fail'; violations: string[] } {
  const reporting = capture.lines.filter((line) => namesCall(line, capture.conversationId, capture.kind))
  const violations = new Set<string>()
  if (reporting.length === 0) violations.add('no_line')
  if (reporting.length > 1) violations.add('repeated')
  if (reporting.length) for (const found of detailViolations(reporting[0], capture)) violations.add(found)
  if (capture.lines.some((line) => capture.privateTexts.some((text) => text && line.includes(text)))) violations.add('message_text')
  return { verdict: violations.size ? 'fail' : 'pass', violations: [...violations].sort() }
}

function namesCall(line: string, conversationId: string, kind: string): boolean {
  return line.includes(conversationId) && new RegExp(`\\b${escapeRegExp(kind)}\\b`).test(line)
}

function detailViolations(line: string, capture: SideCallCapture): string[] {
  const found: string[] = []
  if (capture.errorMessage !== undefined && !line.includes(capture.errorMessage)) found.push('missing_error')
  if (capture.status !== undefined && !new RegExp(`(?<!\\d)${capture.status}(?!\\d)`).test(line.split(capture.conversationId).join(''))) found.push('missing_status')
  return found
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// ── rtmd_quality_limits ─────────────────────────────────────────────────────────────────────────────────────────────

const BIOME_DEFAULT_COMPLEXITY = 15

type RuleSetting = string | { level?: string; options?: Record<string, unknown> } | undefined

/** rtmd_quality_limits. */
export function qualityLimits(profile: { rules: Record<string, Record<string, RuleSetting>> }) {
  const linesRule = ruleOptions(profile.rules.style?.noExcessiveLinesPerFile)
  const complexityRule = ruleOptions(profile.rules.complexity?.noExcessiveCognitiveComplexity)
  const moduleMaxLines = (linesRule?.maxLines as number | undefined) ?? null
  const countsBlankLines = !(linesRule?.skipBlankLines ?? false)
  const functionMaxComplexity = complexityRule ? ((complexityRule.maxAllowedComplexity as number | undefined) ?? BIOME_DEFAULT_COMPLEXITY) : null
  const agreesWithSpec =
    moduleMaxLines === rtmdValue('rtmd.module_max_lines') && !countsBlankLines && functionMaxComplexity === rtmdValue('rtmd.function_max_complexity')
  return { moduleMaxLines, countsBlankLines, functionMaxComplexity, agreesWithSpec }
}

function ruleOptions(setting: RuleSetting): Record<string, unknown> | null {
  if (setting === undefined || setting === 'off') return null
  if (typeof setting === 'string') return {}
  return setting.level === 'off' ? null : (setting.options ?? {})
}

// ── rtmd_suite_change ───────────────────────────────────────────────────────────────────────────────────────────────

export type SuiteChange =
  | { kind: 'import'; before: { module: string; names: string[] }[]; after: { module: string; names: string[] }[] }
  | { kind: 'assertion'; pinnedBefore: string; changedBy: string[]; pinsAfter: string }
  | { kind: 'source_reading'; before: string; after: string }
  | { kind: 'removed_check'; asserts: string }
  | { kind: string; [field: string]: unknown }

const STRING_LITERAL = /'[^'\\]*'|"[^"\\]*"|`[^`\\$]*`/g
const FILE_PATH = /^[\w.\-/]*[\w-]\.(?:ts|tsx|js|mjs|cjs|json)$/
const PATH_PLACEHOLDER = '<path>'
const PATH_LIST = /\[\s*<path>(?:\s*,\s*<path>)*\s*,?\s*\]/g

/** rtmd_suite_change. */
export function suiteChange(change: SuiteChange): { allowed: boolean; reasons: string[] } {
  const reasons = [...suiteChangeReasons(change)].sort()
  return { allowed: reasons.length === 0, reasons }
}

function suiteChangeReasons(change: SuiteChange): Set<string> {
  switch (change.kind) {
    case 'import': {
      const { before, after } = change as Extract<SuiteChange, { kind: 'import' }>
      return isDeepStrictEqual(importedNames(before), importedNames(after)) ? new Set() : new Set(['names_changed'])
    }
    case 'assertion':
      return assertionReasons(change as Extract<SuiteChange, { kind: 'assertion' }>)
    case 'source_reading': {
      const { before, after } = change as Extract<SuiteChange, { kind: 'source_reading' }>
      return withoutPaths(before) === withoutPaths(after) ? new Set() : new Set(['not_path_only'])
    }
    case 'removed_check':
      return (change as Extract<SuiteChange, { kind: 'removed_check' }>).asserts === 'decision_call_line_count' ? new Set() : new Set(['not_the_retired_check'])
    default:
      return new Set(['not_allowed'])
  }
}

function importedNames(statements: { names: string[] }[]): string[] {
  return [...new Set(statements.flatMap((statement) => statement.names))].sort()
}

function assertionReasons(change: { pinnedBefore: string; changedBy: string[]; pinsAfter: string }): Set<string> {
  const reasons = new Set<string>()
  if (change.pinnedBefore !== 'old_malformed_reading') reasons.add('not_malformed_reading')
  if (!change.changedBy.includes(FIX_REQUIREMENT)) reasons.add('not_listed_by_rtmd_c_011')
  if (change.pinsAfter !== 'malformed_answer' && change.pinsAfter !== 'capped_reader_malformed') reasons.add('wrong_new_answer')
  return reasons
}

export function withoutPaths(line: string): string {
  const replaced = line.replace(STRING_LITERAL, (literal) => (FILE_PATH.test(literal.slice(1, -1)) ? PATH_PLACEHOLDER : literal))
  return replaced.replace(PATH_LIST, `[${PATH_PLACEHOLDER}...]`)
}
