// The judge `msti_store_judge` (tools/reference/msti_store_judge.py, vectors sj-001 to sj-037) in TypeScript: one store
// attempt against MSTI-C-002, MSTI-C-007 and MSTI-C-008. msti-vectors.test.ts runs it on every vector case, so a
// flow that feeds it a snapshot is judged exactly as the reference judges.

export type StoreKind = 'registration' | 'job'

export type StoreFault =
  | 'none'
  | 'record_write'
  | 'visibility_write'
  | 'move'
  | 'done_write'
  | 'cancel_while_saving'
  | 'restart_after_record'
  | 'restart_after_move'
  | 'restart_during_save'
  | 'restart_at_done_write'

export interface StoreCapture {
  files: string[]
  temp: string[]
  records: string[]
  listed: string[]
  summary_count: number
}

export interface StoreCaptureAfter extends StoreCapture {
  readable: string[]
  added: string[]
}

export interface StoreAttempt {
  store: StoreKind
  fault: StoreFault
  /** A registration: stored | refused | none; a job: its end state. */
  answer: string
  attempt: string[]
  before: StoreCapture
  after: StoreCaptureAfter
}

export interface StoreVerdict {
  verdict: 'pass' | 'fail'
  violations: string[]
}

const SUCCESS_ANSWERS = new Set(['stored', 'done'])
const JOB_END_REQUIRED: Partial<Record<StoreFault, [string, string]>> = {
  restart_during_save: ['interrupted', 'not_interrupted'],
  restart_at_done_write: ['interrupted', 'not_interrupted'],
  cancel_while_saving: ['cancelled', 'not_cancelled'],
}

export function judgeStore(observed: StoreAttempt): StoreVerdict {
  const isFaulted = observed.fault !== 'none'
  const attempt = new Set(observed.attempt)
  const violations = storageViolations(observed.before, observed.after)
  for (const found of answerViolations(observed, isFaulted)) violations.add(found)
  const outcome = isFaulted ? faultedViolations(observed.before, observed.after, attempt) : storedViolations(observed.before, observed.after, attempt)
  for (const found of outcome) violations.add(found)
  const sorted = [...violations].sort()
  return { verdict: sorted.length > 0 ? 'fail' : 'pass', violations: sorted }
}

function storageViolations(before: StoreCapture, after: StoreCaptureAfter): Set<string> {
  const found = new Set<string>()
  const records = new Set(after.records)
  const files = new Set(after.files)
  const newFiles = after.files.filter((id) => !before.files.includes(id))
  if (newFiles.some((id) => !records.has(id))) found.add('file_without_record')
  if (after.records.some((id) => !files.has(id))) found.add('record_without_file')
  if (after.temp.some((name) => !before.temp.includes(name))) found.add('temp_left')
  return found
}

function answerViolations(observed: StoreAttempt, isFaulted: boolean): Set<string> {
  if (!isFaulted) return new Set(SUCCESS_ANSWERS.has(observed.answer) ? [] : ['store_lost'])
  const found = new Set<string>(SUCCESS_ANSWERS.has(observed.answer) ? ['caller_not_told'] : [])
  const required = JOB_END_REQUIRED[observed.fault]
  if (required && observed.store === 'job' && observed.answer !== required[0]) found.add(required[1])
  return found
}

function faultedViolations(before: StoreCapture, after: StoreCaptureAfter, attempt: Set<string>): Set<string> {
  const found = new Set<string>()
  if (after.files.some((id) => attempt.has(id))) found.add('file_left')
  const shownSomewhere = [...after.listed, ...after.readable, ...after.added].some((id) => attempt.has(id))
  if (shownSomewhere || after.summary_count !== before.summary_count) found.add('shown')
  return found
}

function storedViolations(before: StoreCapture, after: StoreCaptureAfter, attempt: Set<string>): Set<string> {
  const everywhere = (id: string) => after.listed.includes(id) && after.readable.includes(id) && after.added.includes(id)
  const isCounted = after.summary_count === before.summary_count + attempt.size
  return new Set(attempt.size > 0 && [...attempt].every(everywhere) && isCounted ? [] : ['not_shown'])
}
