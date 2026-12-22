// What a media API request leaves in the logs (MGAP-C-090, MGAP-C-091, MGAP-C-111): one request-log entry of source
// `openai` (SF-66) whose bodies, kept only while "Log prompts and responses" is on, carry byte sizes in place of every
// file and base64 value; and one summary line on the daemon log with the method and path, status, code, caller kind,
// job ID and duration. No telemetry.
import type { RequestLogConfig } from '../../config/config'
import type { RequestLog } from '../../observability/request-log'
import type { CallerKind } from './api-caller'

export interface ApiLogDeps {
  requestLog: () => RequestLog | undefined
  config: () => RequestLogConfig
  /** Milliseconds on a monotonic clock. */
  now: () => number
  write: (line: string) => void
}

export interface ApiLogStart {
  method: string
  path: string
  caller: CallerKind
}

/** A request body as logged: text fields as sent, every file part as its byte size. */
export function reducedRequest(body: Record<string, unknown>, files: readonly { field: string; size: number }[]): Record<string, unknown> {
  const reduced: Record<string, unknown> = { ...body }
  for (const file of files) reduced[file.field] = `<file ${file.size} bytes>`
  return reduced
}

/** An answer as logged: every `b64_json` value replaced by the byte size it encodes. */
export function reducedAnswer(answer: Record<string, unknown>, b64Sizes: readonly number[]): Record<string, unknown> {
  if (!Array.isArray(answer.data)) return answer
  const data = (answer.data as Record<string, unknown>[]).map((entry, index) =>
    'b64_json' in entry ? { ...entry, b64_json: `<${b64Sizes[index] ?? 0} bytes>` } : entry,
  )
  return { ...answer, data }
}

export class ApiLogEntry {
  private readonly started: number
  private logId: string | null = null
  private opened = false
  private jobId: string | null = null
  private ended = false

  constructor(
    private readonly deps: ApiLogDeps,
    private readonly start: ApiLogStart,
  ) {
    this.started = deps.now()
  }

  /** Opens the request-log entry with the request's (reduced) body, kept only while bodies are captured. */
  request(body: Record<string, unknown> | null): void {
    if (this.opened) return
    this.opened = true
    const log = this.deps.requestLog()
    const config = this.deps.config()
    if (!log || !config.enabled) return
    const requestBody = body && config.captureBodies ? { requestBody: JSON.stringify(body) } : {}
    this.logId = log.start({ ...DRAFT, ...requestBody })
  }

  job(id: string): void {
    this.jobId = id
  }

  /** The request was answered (or its client left); finalizes the entry and writes the summary line, once. */
  end(status: number, code: string | null, answer?: Record<string, unknown>): void {
    if (this.ended) return
    this.ended = true
    this.request(null)
    const durationMs = this.deps.now() - this.started
    const log = this.deps.requestLog()
    if (log && this.logId) {
      const responseBody = answer && this.deps.config().captureBodies ? { responseBody: JSON.stringify(answer) } : {}
      log.finalize(this.logId, { status, durationMs, ...(code ? { error: { code, message: code } } : {}), ...responseBody })
    }
    const { method, path, caller } = this.start
    this.deps.write(`[media-api] ${method} ${path} ${status} ${code ?? 'ok'} caller=${caller} job=${this.jobId ?? '-'} ${Math.round(durationMs)}ms`)
  }
}

const DRAFT = {
  source: 'openai' as const,
  harness: null,
  codeSessionId: null,
  modelKey: null,
  remote: null,
  stream: false,
  params: {},
  counts: { messages: 0, tools: 0, systemChars: 0 },
}
