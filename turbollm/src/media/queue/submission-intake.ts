// A submission as it arrives (JSON, or multipart with an input image) turned into a job request: every field rule
// checked at once (MGEN-C-011), the requested fields kept exactly as given (MGEN-C-010.2), then resolved against its
// workflow (media-generation/workflows MGWF-C-106), whose problems join the same refusal, so every backend gets and
// records the same values (MGEN-C-013).
import { sniffContentType } from '../domain/content-type'
import { type FieldFailure, validateSubmission } from '../domain/submission'
import { isMode, MGEN_LIMITS, type Mode } from '../domain/values'
import { bufferReader, imageDimensions } from '../store/image-dimensions'
import type { WorkflowRef } from '../backend/contract'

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
  workflow: JobWorkflow
  ignored: string[]
  inputImage: { bytes: Uint8Array; type: string } | null
}

export type Intake = { ok: true; request: JobRequest } | { ok: false; fields: FieldFailure[] }

/** The workflow a job runs, fixed at acceptance (MGWF-C-106): its graph with every mapped target written, and the
 *  input image targets the backend fills with the uploaded image's name. No graph: the backend builds its own. */
export interface JobWorkflow extends WorkflowRef {
  id?: string
  graph?: Record<string, { class_type: string; inputs: Record<string, unknown> }>
  inputImageTargets?: [string, string][]
}

export interface ImageFacts {
  contentType: string
  bytes: number
  width: number
  height: number
}

export type WorkflowIntake =
  | { ok: true; workflow: JobWorkflow; resolved: Record<string, unknown>; ignored: string[] }
  | { ok: false; fields: FieldFailure[] }

/** Resolves a checked submission against the workflow it runs (media-generation/workflows' resolver). */
export interface WorkflowResolver {
  resolve(mode: Mode, requested: Record<string, unknown>, image: ImageFacts | null): Promise<WorkflowIntake>
}

/** How a submission is resolved: the workflow resolver. */
export interface IntakeRules {
  workflows: WorkflowResolver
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
  const resolution = await rules.workflows.resolve(mode, requested, facts)
  if (!resolution.ok) return { ok: false, fields: resolution.fields }
  const inputImage = image && facts ? { bytes: image.bytes, type: facts.contentType } : null
  const requestKey = typeof body.request_key === 'string' && body.request_key !== '' ? body.request_key : null
  const { workflow, resolved, ignored } = resolution
  return { ok: true, request: { mode, origin: body.origin as Record<string, unknown>, requestKey, requested, resolved, workflow, ignored, inputImage } }
}

async function imageFacts(image: ReceivedImage): Promise<ImageFacts> {
  const contentType = sniffContentType(image.bytes)
  const size = await imageDimensions(contentType, bufferReader(image.bytes))
  return { contentType, bytes: image.size, width: size?.width ?? 0, height: size?.height ?? 0 }
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined
}

function isOrigin(value: unknown): boolean {
  return value !== null && typeof value === 'object' && typeof (value as { kind?: unknown }).kind === 'string'
}

/** A seed drawn uniformly from a range, the parent's seed range unless a workflow narrows it (MGWF-C-064). */
export function drawSeed(random: () => number = Math.random, [low, high]: readonly [number, number] = [MGEN_LIMITS.seedMin, MGEN_LIMITS.seedMax]): number {
  return low + Math.floor(random() * (high - low + 1))
}
