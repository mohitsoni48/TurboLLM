// Shared steps of the import, mapping, edit and submission checks of media-generation/workflows: a world torn down
// with the test, imports saved through the workflow routes, the refusal parts the seam plan names (plan section 6:
// an import or save refusal is `error.code` with `params`, or `error.problems` listing `{ code, params }`; a job
// refusal is `mgen.error.field_invalid` with `fields[i] = { field, rule | code, params }`), and one job's record and
// the graph comfy-stub received for it.
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import type { CallResult, InputImage, JobRecord, SubmitBody } from '../../../test/test-support/contract-client'
import { type Graph, mgwfFixtureBytes, type Mode } from './mgwf-spec'
import type { SaveBody, WorkflowCapabilitiesAnswer, WorkflowRecordAnswer } from './workflow-client'
import { bootWorkflowWorld, type WorkflowWorld, type WorkflowWorldOptions } from './workflow-world'

/** A media host stopped when the test ends. */
export async function bootWorld(t: TestContext, options: WorkflowWorldOptions = {}): Promise<WorkflowWorld> {
  const w = await bootWorkflowWorld(options)
  t.after(() => w.stop())
  return w
}

/** The world after a daemon restart on the same data folder, stopped when the test ends. */
export async function rebootWorld(t: TestContext, w: WorkflowWorld, changes: Partial<WorkflowWorldOptions> = {}): Promise<WorkflowWorld> {
  const next = await w.reboot(changes)
  t.after(() => next.stop())
  return next
}

export async function readCapabilities(w: WorkflowWorld, what: string): Promise<WorkflowCapabilitiesAnswer> {
  const answer = await w.workflows.capabilities()
  assert.equal(answer.status, 200, `${what}: the capabilities read answered ${answer.status} ${JSON.stringify(answer.body).slice(0, 300)}`)
  return answer.body
}

/** A committed graph's bytes (`t2i-basic.json`). */
export function graphBytes(name: string): Buffer {
  return mgwfFixtureBytes(`graphs/${name}`)
}

/** Imports `bytes` and saves it (the proposal for its mode unless a mapping is given), failing on any refusal. */
export async function importSaved(
  w: WorkflowWorld,
  bytes: Uint8Array,
  body: Omit<SaveBody, 'mapping'> & { mapping?: SaveBody['mapping'] },
  fileName = `${body.name}.json`,
): Promise<WorkflowRecordAnswer> {
  const saved = await w.workflows.importAndSave(bytes, fileName, body)
  assert.equal(saved.status, 200, `importing and saving "${body.name}" answered ${saved.status} ${JSON.stringify(saved.body).slice(0, 400)}`)
  return saved.body
}

/** The imported workflow records the daemon keeps (`<data>/media/workflows/imported/`). */
export function storedImports(w: WorkflowWorld): string[] {
  const folder = join(w.daemon.dataDir, 'media', 'workflows', 'imported')
  return existsSync(folder) ? readdirSync(folder).sort() : []
}

export interface Problem {
  code: string
  params: Record<string, unknown>
}

/** Every problem a refused import, save or edit names: `error.code` itself and each of `error.problems`. */
export function problemsOf(answer: CallResult<unknown>): Problem[] {
  if (answer.status < 300) return []
  const error = (answer.body as { error?: { code?: string; params?: Record<string, unknown>; problems?: Problem[] } }).error
  if (!error) return []
  const listed = (error.problems ?? []).map((p) => ({ code: p.code, params: p.params ?? {} }))
  return error.code === undefined ? listed : [{ code: error.code, params: error.params ?? {} }, ...listed]
}

/** The params of the problem with `code`, failing with everything the answer named when there is none. */
export function problemNamed(answer: CallResult<unknown>, code: string, label: string): Record<string, unknown> {
  const found = problemsOf(answer).find((p) => p.code === code)
  assert.ok(found, `${label}: expected a refusal with ${code}, got ${answer.status} ${JSON.stringify(answer.body).slice(0, 400)}`)
  return found.params
}

/** The params, with the field it is listed on, of the problem with `code` that an accepted answer (2xx) flags in
 *  `body.problems` for the user to resolve, such as a replacement's missing targets (MGWF-C-047.2). */
export function flaggedProblem(answer: CallResult<unknown>, code: string, label: string): Record<string, unknown> {
  assert.ok(answer.status < 300, `${label}: expected an accepted answer flagging ${code}, got ${answer.status}`)
  const listed = (answer.body as { problems?: (Problem & { field?: string })[] }).problems ?? []
  const found = listed.find((p) => p.code === code)
  assert.ok(found, `${label}: expected ${code} in problems, got ${JSON.stringify(answer.body).slice(0, 400)}`)
  return { field: found.field, ...found.params }
}

export interface FieldRefusal {
  field: string
  rule?: string
  code?: string
  params?: Record<string, unknown>
}

/** The workflow rule a refused job names for `field` (`mgwf.rule.*` as `code` or `rule`), with its params. */
export function fieldRefusal(answer: CallResult<unknown>, field: string, label: string): { rule: string; params: Record<string, unknown> } {
  assert.ok(answer.failure, `${label}: expected a refusal, got ${answer.status} ${JSON.stringify(answer.body).slice(0, 300)}`)
  assert.equal(answer.failure.category, 'invalid_input', `${label}: category`)
  assert.equal(answer.failure.code, 'mgen.error.field_invalid', `${label}: reason key`)
  const fields = (answer.failure.fields ?? []) as FieldRefusal[]
  const entry = fields.find((f) => f.field === field)
  assert.ok(entry, `${label}: no refusal names ${field}: ${JSON.stringify(fields)}`)
  const rule = [entry.code, entry.rule].find((r) => typeof r === 'string' && r.startsWith('mgwf.rule.')) ?? String(entry.code ?? entry.rule)
  return { rule, params: entry.params ?? {} }
}

/** A job record with the workflow it ran (`{ id, name, version }`, version a string). */
export type WorkflowJobRecord = Omit<JobRecord, 'workflow'> & { workflow: { id?: string; name: string; version: string } | null }

export interface RanJob {
  id: string
  record: WorkflowJobRecord
  /** The graph comfy-stub received for this job. */
  graph: Graph
  /** Index of the job's prompt in comfy-stub's list. */
  prompt: number
}

export function apiOrigin(request: string): SubmitBody['origin'] {
  return { kind: 'api', request }
}

/** Submits one job and waits for its graph at comfy-stub, so one job's prompt is never read as another's. */
export async function submitToStub(w: WorkflowWorld, body: Omit<SubmitBody, 'origin'>, image?: InputImage): Promise<RanJob> {
  const before = w.stub.prompts.length
  const answer = await w.client.submit({ ...body, origin: apiOrigin(`mgwf-${before}`) }, image)
  assert.ok(answer.status < 300 && typeof answer.body.id === 'string', `submitting ${JSON.stringify(body).slice(0, 200)} answered ${answer.status} ${JSON.stringify(answer.body).slice(0, 400)}`)
  await w.stub.waitForPrompts(before + 1)
  return { id: answer.body.id, record: await jobRecord(w, answer.body.id), graph: w.stub.prompts[before].graph as Graph, prompt: before }
}

export async function jobRecord(w: WorkflowWorld, jobId: string): Promise<WorkflowJobRecord> {
  const status = await w.client.status(jobId)
  assert.equal(status.status, 200, `the status of ${jobId} answered ${status.status} ${JSON.stringify(status.body).slice(0, 300)}`)
  return status.body.record as unknown as WorkflowJobRecord
}

/** The value comfy-stub received at one node input. */
export function inputOf(graph: Graph, node: string, input: string): unknown {
  assert.ok(graph[node], `the graph has no node ${node}: nodes ${Object.keys(graph).join(', ')}`)
  return graph[node].inputs[input]
}

/** The workflow a record names, comparable with `{ id, name, version }`. */
export function ranWorkflow(record: WorkflowJobRecord): { id: unknown; name: unknown; version: unknown } {
  return { id: record.workflow?.id, name: record.workflow?.name, version: record.workflow?.version }
}

export function modeOf(read: WorkflowCapabilitiesAnswer, mode: Mode): WorkflowCapabilitiesAnswer['modes'][Mode] {
  const found = read.modes[mode]
  assert.ok(found, `the read has no ${mode}: ${Object.keys(read.modes ?? {}).join(', ')}`)
  return found
}
