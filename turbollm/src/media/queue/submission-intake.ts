// A submission as it arrives (JSON, or multipart with an input image) turned into a job request: every field rule
// checked at once (MGEN-C-011), the requested fields kept exactly as given (MGEN-C-010.2), and the parameters the
// job will run with resolved now, a seed included, so every backend gets and records the same values (MGEN-C-013).
import { sniffContentType } from '../domain/content-type'
import { type FieldFailure, validateSubmission } from '../domain/submission'
import { isMode, MGEN_LIMITS, type Mode } from '../domain/values'
import { bufferReader, imageDimensions } from '../store/image-dimensions'
import { ignoredFields, type WorkflowCatalogue, type WorkflowDefinition } from './workflows'

const REQUESTED_FIELDS = ['prompt', 'negative_prompt', 'width', 'height', 'length_s', 'seed', 'steps', 'workflow_id'] as const
const NUMBER_FIELDS: Record<string, string> = { length_s: 'length', steps: 'steps', seed: 'seed', width: 'width', height: 'height' }

/** The input image part as received: its bytes, cut short once past the input limit (then `size` passes it). */
export interface ReceivedImage {
  bytes: Uint8Array
  size: number
}

export interface JobRequest {
  mode: Mode
  origin: Record<string, unknown>
  requestKey: string | null
  requested: Record<string, unknown>
  resolved: Record<string, unknown>
  workflow: WorkflowDefinition
  ignored: string[]
  inputImage: { bytes: Uint8Array; type: string } | null
}

export type Intake = { ok: true; request: JobRequest } | { ok: false; fields: FieldFailure[] }

/** How a submission is resolved: the seed of a job that asked for none, and the workflow each mode runs. */
export interface IntakeRules {
  randomSeed: () => number
  workflowFor: WorkflowCatalogue
}

/** Checks and resolves a submission. */
export async function takeSubmission(body: Record<string, unknown>, image: ReceivedImage | null, rules: IntakeRules): Promise<Intake> {
  const typeFailures = Object.entries(NUMBER_FIELDS)
    .filter(([field]) => body[field] !== undefined && body[field] !== null && typeof body[field] !== 'number')
    .map(([, name]) => ({ field: name, rule: 'must be a number' }))
  const facts = image ? await imageFacts(image) : null
  const verdict = validateSubmission({
    mode: typeof body.mode === 'string' ? body.mode : '',
    prompt: typeof body.prompt === 'string' ? body.prompt : '',
    negativePrompt: typeof body.negative_prompt === 'string' ? body.negative_prompt : undefined,
    inputImage: facts,
    lengthS: numberOrUndefined(body.length_s),
    steps: numberOrUndefined(body.steps),
    seed: numberOrUndefined(body.seed),
  })
  const originFailures = isOrigin(body.origin) ? [] : [{ field: 'origin', rule: 'must name where the request came from' }]
  const fields = [...typeFailures, ...(verdict.accepted ? [] : verdict.fields), ...originFailures]
  if (fields.length > 0 || !isMode(body.mode)) return { ok: false, fields }
  const mode = body.mode
  const requested = Object.fromEntries(REQUESTED_FIELDS.filter((field) => field in body).map((field) => [field, body[field]]))
  const workflow = rules.workflowFor(mode)
  const resolved = resolve(workflow, requested, facts, rules.randomSeed)
  const inputImage = image && facts ? { bytes: image.bytes, type: facts.contentType } : null
  const requestKey = typeof body.request_key === 'string' && body.request_key !== '' ? body.request_key : null
  return { ok: true, request: { mode, origin: body.origin as Record<string, unknown>, requestKey, requested, resolved, workflow, ignored: ignoredFields(workflow, requested), inputImage } }
}

async function imageFacts(image: ReceivedImage): Promise<{ contentType: string; bytes: number; width: number; height: number }> {
  const contentType = sniffContentType(image.bytes)
  const size = await imageDimensions(contentType, bufferReader(image.bytes))
  return { contentType, bytes: image.size, width: size?.width ?? 0, height: size?.height ?? 0 }
}

function resolve(
  workflow: WorkflowDefinition,
  requested: Record<string, unknown>,
  image: { width: number; height: number } | null,
  randomSeed: () => number,
): Record<string, unknown> {
  // A field the workflow does not read is recorded as ignored and never sent to the backend (MGEN-C-013.4).
  const resolved: Record<string, unknown> = { prompt: requested.prompt }
  if (workflow.fields.includes('negative_prompt')) resolved.negative_prompt = requested.negative_prompt ?? ''
  for (const [field, fallback] of Object.entries(workflow.defaults)) resolved[field] = numberOrUndefined(requested[field]) ?? fallback
  if (image) Object.assign(resolved, { width: image.width, height: image.height })
  resolved.seed = numberOrUndefined(requested.seed) ?? randomSeed()
  return resolved
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined
}

function isOrigin(value: unknown): boolean {
  return value !== null && typeof value === 'object' && typeof (value as { kind?: unknown }).kind === 'string'
}

/** A seed drawn uniformly from the seed range. */
export function drawSeed(random: () => number = Math.random): number {
  return Math.floor(random() * (MGEN_LIMITS.seedMax + 1))
}
