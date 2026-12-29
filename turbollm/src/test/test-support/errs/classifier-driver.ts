// The classifier driver of checks.md (Harness): the classifier process (nsfw-classifier-child.ts, started as the
// daemon starts it from source: node --import tsx) with piped input and output, request lines written and its input
// closed, its answer lines and exit status recorded; and the request handler object of ERRS-C-108 built directly
// (the plan's `ClassifierRequests` in classifier-requests.ts). The model is the shipped classifier model in
// turbollm/.nsfw-classifier/, linked into a worktree from the main checkout (ERRS-SF-11); without it the driver
// stops with a harness error. Transcripts are judged by `errs_classifier_transcript`.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { untilDeadline } from '../../../media/test/test-support/deadline'

const TURBOLLM = fileURLToPath(new URL('../../../../', import.meta.url))
const CHILD = join(TURBOLLM, 'src', 'media', 'nsfw', 'classifier', 'nsfw-classifier-child.ts')
const MANIFEST = join(TURBOLLM, 'nsfw-classifier.json')
const INSTALL = join(TURBOLLM, '.nsfw-classifier')
const RUN_DEADLINE_MS = 60_000

export type RequestKind = 'load' | 'frame' | 'other'

export interface Answer {
  id: number
  ok: boolean
  error?: string
  score?: number
}

export interface Transcript {
  requests: { id: number; kind: RequestKind }[]
  answers: Answer[]
  exit_status: number | null
}

/** The request line of `kind` with id `id`: the shipped model's load, one test frame, or a request of no known kind. */
export function requestLine(id: number, kind: RequestKind): string {
  if (kind === 'load') return JSON.stringify({ id, load: shippedModel() })
  if (kind === 'frame') return JSON.stringify({ id, frame: testFrame() })
  return JSON.stringify({ id, unknown: true })
}

/** Why a test that loads the shipped model is skipped, or false where the model is there (`npm run build` fetches it). */
export function classifierModelMissing(): string | false {
  const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8')) as Record<string, unknown>
  return !existsSync(join(INSTALL, String(manifest.model))) && 'the shipped classifier model is not here: run `node scripts/fetch-nsfw-classifier.mjs`'
}

function shippedModel(): { modelPath: string; manifest: Record<string, unknown> } {
  const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8')) as Record<string, unknown>
  const modelPath = join(INSTALL, String(manifest.model))
  if (!existsSync(modelPath)) {
    throw new Error(`harness error: the shipped classifier model ${modelPath} is missing; link turbollm/.nsfw-classifier/ from the main checkout (ERRS-SF-11)`)
  }
  return { modelPath, manifest }
}

/** A mid-grey frame at the model's input size. */
function testFrame(): { width: number; height: number; channels: number; data: string } {
  const side = 384
  return { width: side, height: side, channels: 3, data: Buffer.alloc(side * side * 3, 128).toString('base64') }
}

/** When the driver closes the process's input: straight after the last request (the drain checks), or only once
 *  every request has been answered (a check of the answers alone, which must not depend on the drain). */
export type InputClose = 'straight_after' | 'after_answers'

/** Starts the process, writes `requests` in order, closes its input as `close` says, and records the run. */
export async function processTranscript(requests: { id: number; kind: RequestKind }[], close: InputClose = 'straight_after'): Promise<Transcript> {
  const lines = requests.map((request) => requestLine(request.id, request.kind))
  const child = spawn(process.execPath, ['--import', 'tsx', CHILD], { cwd: TURBOLLM, stdio: ['pipe', 'pipe', 'inherit'] })
  const answers: Answer[] = []
  let allAnswered: () => void = () => undefined
  const answered = new Promise<void>((resolve) => {
    allAnswered = resolve
  })
  createInterface({ input: child.stdout }).on('line', (line) => {
    answers.push(JSON.parse(line) as Answer)
    if (answers.length >= requests.length) allAnswered()
  })
  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)))
  for (const line of lines) child.stdin.write(`${line}\n`)
  if (close === 'after_answers' && requests.length > 0) {
    await untilDeadline(answered, 'the classifier process', () => `answered ${answers.length} of ${requests.length}`, RUN_DEADLINE_MS)
  }
  child.stdin.end()
  try {
    const status = await untilDeadline(exited, 'the classifier process', () => `answered ${answers.length} of ${requests.length}, still running`, RUN_DEADLINE_MS)
    await new Promise((resolve) => setImmediate(resolve))
    return { requests, answers, exit_status: status }
  } finally {
    if (child.exitCode === null) child.kill()
  }
}

export type ClassifierJudgeViolation = 'missing_answer' | 'extra_answer' | 'out_of_order' | 'bad_exit' | 'frame_unloaded' | 'no_error_text'

/** `errs_classifier_transcript`. */
export function judgeTranscript(transcript: Transcript): ClassifierJudgeViolation[] {
  const sent = transcript.requests.map((request) => request.id)
  const answered = transcript.answers.map((answer) => answer.id)
  const violations = new Set<ClassifierJudgeViolation>()
  if (sent.some((id) => !answered.includes(id))) violations.add('missing_answer')
  if (answered.some((id) => !sent.includes(id)) || answered.length !== new Set(answered).size) violations.add('extra_answer')
  const firstAnswers = [...new Set(answered)]
  if (JSON.stringify(firstAnswers) !== JSON.stringify(sent.filter((id) => firstAnswers.includes(id)))) violations.add('out_of_order')
  if (transcript.exit_status !== 0 && transcript.exit_status !== null) violations.add('bad_exit')
  const kinds = new Map(transcript.requests.map((request) => [request.id, request.kind]))
  let isLoaded = false
  for (const answer of transcript.answers) {
    const kind = kinds.get(answer.id)
    if (kind === 'frame' && answer.ok && !isLoaded) violations.add('frame_unloaded')
    if (kind === 'load' && answer.ok) isLoaded = true
    if (!answer.ok && !answer.error) violations.add('no_error_text')
  }
  return [...violations].sort()
}
