// Submissions and queue reads shared by the jobs and queue checks: a vector case of mgen_submission as the body the
// contract client sends, the comparable part of a queue snapshot, and the failure body of a refused field.
import assert from 'node:assert/strict'
import type { CallResult, ContractClient, InputImage, QueueSnapshot, SubmitBody } from './contract-client'
import { type InputImageDescriptor, inputImageFor } from './jobs-images'
import { specStrings, type VectorCase } from './vectors'

export interface SubmissionInput {
  mode: SubmitBody['mode']
  prompt?: string | { repeat: string; times: number }
  negative_prompt?: string | { repeat: string; times: number }
  input_image: InputImageDescriptor | null
  length_s?: number
  steps?: number
  seed?: number | null
}

export interface SubmissionExpect {
  accepted: boolean
  category?: string
  fields?: string[]
}

export type SubmissionCase = VectorCase<SubmissionInput, SubmissionExpect>

/** The body and input image of one vector case, from an API origin. */
export function caseSubmission(input: SubmissionInput, caseId: string): { body: SubmitBody; image?: InputImage } {
  const { input_image: descriptor, prompt, negative_prompt: negative, ...fields } = input
  const body = { ...fields, origin: { kind: 'api', request: `vector-${caseId}` } } as SubmitBody
  if (prompt !== undefined) body.prompt = expand(prompt)
  if (negative !== undefined) body.negative_prompt = expand(negative)
  return descriptor ? { body, image: inputImageFor(descriptor) } : { body }
}

function expand(text: string | { repeat: string; times: number }): string {
  return typeof text === 'string' ? text : text.repeat.repeat(text.times)
}

/** The part of a queue snapshot a refused submission must leave unchanged: the running job and the queued jobs. */
export function queueShape(snapshot: QueueSnapshot): { running: string | null; queued: number; jobs: string[] } {
  return { running: snapshot.running?.id ?? null, queued: snapshot.queued, jobs: snapshot.jobs.map((job) => job.id) }
}

/** Jobs queued or running, from a queue snapshot. */
export function queueLength(snapshot: QueueSnapshot): number {
  return (snapshot.running ? 1 : 0) + snapshot.queued
}

/** The queue snapshot, asserting the read itself worked (so an unchanged snapshot is not two failed reads). */
export async function readQueue(client: ContractClient, criterion: string): Promise<QueueSnapshot> {
  const read = await client.queue()
  assert.equal(read.status, 200, `${criterion}: the queue snapshot read answered ${read.status} ${JSON.stringify(read.body)}`)
  return read.body
}

/** Asserts a submission answer matches a vector expectation: accepted with a job ID, or refused `invalid_input`
 *  naming exactly the expected fields, each with `string:mgen.error.field_invalid` filled for that field. */
export function assertSubmissionAnswer(answer: CallResult<{ id: string; state: string }>, expect: SubmissionExpect, label: string): void {
  if (expect.accepted) {
    assert.ok(answer.status >= 200 && answer.status < 300, `${label}: expected acceptance, got ${answer.status} ${JSON.stringify(answer.body)}`)
    assert.equal(typeof answer.body.id, 'string', `${label}: the acceptance carries no job ID`)
    return
  }
  assert.ok(answer.failure, `${label}: expected a refusal, got ${answer.status} ${JSON.stringify(answer.body)}`)
  assert.equal(answer.failure.category, expect.category, `${label}: category`)
  assert.equal(answer.failure.code, 'mgen.error.field_invalid', `${label}: reason key`)
  const fields = answer.failure.fields ?? []
  assert.deepEqual(fields.map((f) => f.field).sort(), [...(expect.fields ?? [])].sort(), `${label}: offending fields`)
  for (const entry of fields) assert.equal(entry.reason, fieldInvalid(entry.field, entry.rule), `${label}: reason of ${entry.field}`)
}

/** `string:mgen.error.field_invalid` filled for one field. */
export function fieldInvalid(field: string, rule: string): string {
  return specStrings()['mgen.error.field_invalid'].replace('{field}', field).replace('{rule}', rule)
}
