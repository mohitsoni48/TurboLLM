// The characterisation corpus (RTMD-C-101): case definitions, how a case is run against a daemon, and the recorded
// files under ../corpus/. A case builds its stores' starting state through the daemon (its `prepare`), sends one
// request as one caller and captures the answer: status, the headers it names, and the parsed body, or for an event
// stream the frame list to its end. The recorded answer is replayed with rtmd_replay_judge (judges.ts), passing each
// daemon's own address, port and share host as environment texts.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getAdvertisedHost, getLanIp } from '../../../net'
import { writeFileAtomicSync } from '../../../util/atomic-write'
import type { Fixtures } from './fixtures'
import type { ScriptedCodeRunner } from './scripted-code-runner'
import { type Answer, type Frame, type ReplayVerdict, replayJudge } from './judges'
import type { Caller, RequestInit, RtmdDaemon } from './rtmd-daemon'
import { SseReader } from './sse'

export const CORPUS_DIR = fileURLToPath(new URL('../corpus/', import.meta.url))

/** The base commit the corpus was recorded on: the one place its hash is kept (corpus/base.json). */
export function corpusBase(): { baseCommit: string; branch: string } {
  return JSON.parse(readFileSync(join(CORPUS_DIR, 'base.json'), 'utf8')) as { baseCommit: string; branch: string }
}

export interface CaseRequest extends RequestInit {
  caller: Caller
  path: string
}

export type Envelope = 'chat' | 'code' | 'ext'

export interface CaseDefinition<W = CaseWorld> {
  id: string
  /** The criteria this case is evidence for. */
  criteria: string[]
  /** The route group of the Terms. */
  group: string
  /** `METHOD /path/pattern` as registered: what the malformed-body sweep checks coverage against. */
  route: string
  /** Requirement IDs that change this case's answer (only RTMD-C-011 is allowed). */
  changedBy?: string[]
  /** A malformed-body case of a route that reads a JSON body, answered in this envelope after RTMD-C-011. */
  malformed?: Envelope
  /** Answer headers recorded besides Content-Type. */
  headers?: string[]
  /** Runs on a daemon of its own: its answer reads state every other case changes (a list, a usage total). */
  fresh?: boolean
  prepare(world: W): Promise<CaseRequest>
  /** After the answer: lets a paused turn go on, so the next case starts on a quiet daemon. */
  settle?(world: W): Promise<void>
}

export interface CaseWorld {
  rtmd: RtmdDaemon
  fx: Fixtures
  /** The Code agent stand-in every world's Code sessions run on. */
  code: ScriptedCodeRunner
}

export interface RecordedCase {
  id: string
  group: string
  criteria: string[]
  route: string
  caller: Caller
  request: { method: string; path: string; headers: Record<string, string>; body: string | null }
  answer: Answer
  changedBy: string[]
  malformed: Envelope | null
  environment: Record<string, string>
}

export interface CorpusFile {
  corpus: string
  cases: RecordedCase[]
}

const ALWAYS_RECORDED = ['content-type']
const STREAM_DEADLINE_MS = 30_000

/** Runs one case: its request as recorded, and the answer the daemon gave. */
export async function runCase<W extends CaseWorld>(world: W, definition: CaseDefinition<W>): Promise<{ caller: Caller; request: RecordedCase['request']; answer: Answer }> {
  const request = await definition.prepare(world)
  const method = request.method ?? 'GET'
  const res = await world.rtmd.call(request.caller, request.path, request)
  const answer = await captureAnswer(res, [...ALWAYS_RECORDED, ...(definition.headers ?? [])])
  await definition.settle?.(world)
  const body = request.body === undefined ? null : typeof request.body === 'string' ? request.body : JSON.stringify(request.body)
  return { caller: request.caller, request: { method, path: request.path, headers: request.headers ?? {}, body }, answer }
}

/** The answer as the corpus records it. */
export async function captureAnswer(res: Response, headerNames: string[]): Promise<Answer> {
  const headers: Record<string, string> = {}
  for (const name of headerNames) {
    const value = res.headers.get(name)
    if (value !== null) headers[name.toLowerCase()] = value
  }
  if ((res.headers.get('content-type') ?? '').startsWith('text/event-stream')) {
    return { status: res.status, headers, frames: await new SseReader(res).rest(STREAM_DEADLINE_MS) }
  }
  const text = await res.text()
  return { status: res.status, headers, body: parseBody(text) }
}

function parseBody(text: string): unknown {
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch (error) {
    if (error instanceof SyntaxError) return { text }
    throw error
  }
}

/** The texts this daemon chose that an answer may carry: its own address, port, the chat share host and the scratch
 *  repository of the last Code session made. */
export function environmentOf(world: CaseWorld): Record<string, string> {
  const shareHost = getAdvertisedHost()?.host ?? getLanIp() ?? '127.0.0.1'
  const repository: Record<string, string> = world.fx.lastRepository ? { '<repo>': world.fx.lastRepository } : {}
  return { '<origin>': world.rtmd.origin, '<share-host>': shareHost, '<port>': String(world.rtmd.port), ...repository }
}

/** Fields whose value is a measured duration or rate, not part of an answer's contract: a turn's `stats` timings. They
 *  differ between two runs of the same code, so both sides are judged with them blanked. */
const MEASURED = new Set(['ttftMs', 'totalMs', 'thinkMs', 'genMs', 'tps', 'promptMs', 'promptTps', 'elapsedMs', 'loadElapsedMs', 'durationMs'])
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g
const ISO_TIME = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g
const TIME_KEY = /(At|_at)$|^(ts|timestamp)$/

/** The answer as both sides of a replay are judged: rtmd_normalise first sees it with measured timings blanked, every
 *  UUID replaced by its order of appearance (rtmd_normalise leaves a `variantGroup` and an ID inside a URL as they are),
 *  and every time made one text (two times one run gives in the same millisecond, another run gives in two). The
 *  test author's report lists these as spec feedback on rtmd_normalise. */
export function withoutMeasurements(answer: Answer): Answer {
  const uuids = new Map<string, string>()
  const text = (value: string): string => value.replace(ISO_TIME, '<iso-time>').replace(UUID, (raw) => uuids.get(raw) ?? uuids.set(raw, `<uuid:${uuids.size + 1}>`).get(raw) as string)
  const blank = (value: unknown, key = ''): unknown => {
    if (typeof value === 'string') return text(value)
    if (typeof value === 'number' && (MEASURED.has(key) || TIME_KEY.test(key))) return '<measured>'
    if (Array.isArray(value)) return value.map((item) => blank(item))
    if (value === null || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, blank(item, name)]))
  }
  const frames = answer.frames?.map((frame: Frame) => ('data' in frame ? { ...frame, data: blank(frame.data) } : frame))
  const headers = Object.fromEntries(Object.entries(answer.headers ?? {}).map(([name, value]) => [name, text(value)]))
  return { ...answer, headers, ...('body' in answer ? { body: blank(answer.body) } : {}), ...(frames ? { frames } : {}) }
}

/** Judges a replayed answer against its recorded case; `asBase` ignores `changedBy` (flow:rtmd-corpus-on-base). */
export function judgeReplay(recorded: RecordedCase, replayed: Answer, environment: Record<string, string>, asBase = false): ReplayVerdict {
  return replayJudge({
    recorded: withoutMeasurements(recorded.answer),
    replayed: withoutMeasurements(replayed),
    changedBy: asBase ? [] : recorded.changedBy,
    environment: { recorded: recorded.environment, replayed: environment },
  })
}

export function readCorpus(name: string): CorpusFile {
  return JSON.parse(readFileSync(join(CORPUS_DIR, `${name}.json`), 'utf8')) as CorpusFile
}

export function writeCorpus(file: CorpusFile): void {
  writeFileAtomicSync(join(CORPUS_DIR, `${file.corpus}.json`), `${JSON.stringify(file, null, 1)}\n`)
}

/** Whether the judge runs the corpus as on the base commit: every case's `changedBy` ignored (RTMD_JUDGE_AS_BASE=1). */
export function judgingAsBase(): boolean {
  return process.env.RTMD_JUDGE_AS_BASE === '1'
}
