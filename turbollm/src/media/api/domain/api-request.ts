// One media API request mapped onto a parent job submission, or refused (MGAP-C-102, MGAP-C-107): the body type per
// endpoint, the Idempotency-Key, the parameters the API refuses, `size`, `n` and `response_format`, then the parent's
// own field rules (validateSubmission) with the parent's field names mapped back to the request's.
import { sniffContentType, SNIFF_BYTES } from '../../domain/content-type'
import { validateSubmission } from '../../domain/submission'
import type { Mode } from '../../domain/values'
import type { MediaApiEndpoint } from './api-route'
import { checkIdempotencyKey } from './idempotency-key'
import {
  type ApiRefusal,
  type FieldRule,
  ignoredFields,
  invalidInput,
  nAccepted,
  numberField,
  parseSize,
  refusedParameter,
  requestName,
} from './request-fields'

export type { ApiRefusal, FieldRule } from './request-fields'

export interface ApiRequestFile {
  field: string
  bytes: Uint8Array
  /** The part's full size when `bytes` was cut short (the reader keeps just past the input limit). */
  size?: number
}

export interface ApiRequestInput {
  endpoint: MediaApiEndpoint
  bodyType: 'json' | 'multipart' | 'none'
  body: unknown
  files: ApiRequestFile[]
  query: Record<string, string>
  idempotencyKey?: string
}

export interface ApiSubmission {
  ok: true
  /** The parent submission by its wire names (mode, prompt, negative_prompt, width, height, length_s, seed, steps,
   *  workflow_id, request_key); a field the request does not set is absent. */
  submission: Record<string, unknown>
  ignored: string[]
  responseFormat?: 'b64_json' | 'url'
  requestKey: string | null
  /** The file part that becomes the input image. */
  imageField?: string
}

export interface InstalledWorkflows {
  workflowIds(mode: Mode): readonly string[]
}

const BODY_TYPES: Partial<Record<MediaApiEndpoint, { types: string[]; expected: string }>> = {
  'images.generations': { types: ['json'], expected: 'JSON' },
  'images.edits': { types: ['multipart'], expected: 'multipart/form-data' },
  'videos.create': { types: ['json', 'multipart'], expected: 'JSON or multipart/form-data' },
}

/** The `{expected}` body type named by an invalid_content_type refusal of `endpoint`. */
export function expectedBodyType(endpoint: MediaApiEndpoint): string {
  return BODY_TYPES[endpoint]?.expected ?? 'JSON'
}

/** The parent submission of `request`, or the first refusal it meets. */
export function mediaApiSubmission(request: ApiRequestInput, installed: InstalledWorkflows): ApiSubmission | ApiRefusal {
  const bodyTypes = BODY_TYPES[request.endpoint]
  if (!bodyTypes) return otherEndpoint(request)
  if (!bodyTypes.types.includes(request.bodyType)) return { ok: false, cause: 'invalid_content_type' }
  const key = checkIdempotencyKey(request.idempotencyKey)
  if (!key.ok) return { ok: false, cause: 'invalid_idempotency_key' }
  const body = (request.body ?? {}) as Record<string, unknown>
  const image = pickImage(request)
  if (!image.ok) return image
  const early = earlyRefusal(request.endpoint, body)
  if (early) return early
  return submissionOf(request, body, image, key.key, installed)
}

/** The content, retrieve, list and delete endpoints carry no submission; content reads `variant` (MGAP-C-042.4). */
function otherEndpoint(request: ApiRequestInput): ApiSubmission | ApiRefusal {
  const variant = request.query.variant
  if (request.endpoint === 'videos.content' && variant !== undefined && variant !== 'video') {
    return { ok: false, cause: 'unsupported_parameter', param: 'variant' }
  }
  return { ok: true, submission: {}, ignored: [], requestKey: null }
}

type PickedImage = { ok: true; file: ApiRequestFile | null; name: string }

/** The one input image file: `image` or `image[]` on edits, `input_reference` on a video create. */
function pickImage(request: ApiRequestInput): PickedImage | ApiRefusal {
  const edits = request.endpoint === 'images.edits'
  const names = edits ? ['image', 'image[]'] : ['input_reference']
  const param = edits ? 'image' : 'input_reference'
  if (edits && request.files.some((f) => f.field === 'mask')) return { ok: false, cause: 'unsupported_parameter', param: 'mask' }
  const images = request.files.filter((f) => names.includes(f.field))
  if (images.length > 1) return { ok: false, cause: 'unsupported_parameter', param }
  return { ok: true, file: images[0] ?? null, name: images[0]?.field ?? param }
}

/** Refusals of the API's own forms, before the parent's field rules. */
function earlyRefusal(endpoint: MediaApiEndpoint, body: Record<string, unknown>): ApiRefusal | null {
  const refused = refusedParameter(body)
  if (refused) return { ok: false, cause: 'unsupported_parameter', param: refused }
  if (!nAccepted(body.n)) return { ok: false, cause: 'n_unsupported', param: 'n' }
  if (parseSize(body.size) === false) return { ok: false, cause: 'invalid_size', param: 'size' }
  const format = body.response_format
  if (endpoint !== 'videos.create' && format !== undefined && format !== 'b64_json' && format !== 'url') {
    return { ok: false, cause: 'invalid_response_format', param: 'response_format' }
  }
  return null
}

function modeOf(endpoint: MediaApiEndpoint, image: PickedImage): Mode {
  if (endpoint === 'images.generations') return 'text_to_image'
  if (endpoint === 'images.edits') return 'image_to_image'
  return image.file ? 'image_to_video' : 'text_to_video'
}

interface Numbers {
  seed?: number
  steps?: number
  length_s?: number
  failures: FieldRule[]
}

const NOT_A_NUMBER = 'must be a number'

function numbersOf(body: Record<string, unknown>, fromText: boolean): Numbers {
  const numbers: Numbers = { failures: [] }
  const take = (name: 'seed' | 'steps' | 'length_s', requestField: string, text: boolean) => {
    const value = numberField(body[requestField], text)
    if (value === 'not_a_number') numbers.failures.push({ field: requestField, rule: NOT_A_NUMBER })
    else if (value !== undefined) numbers[name] = value
  }
  take('seed', 'seed', fromText)
  take('steps', 'steps', fromText)
  take('length_s', 'seconds', true)
  return numbers
}

function submissionOf(
  request: ApiRequestInput,
  body: Record<string, unknown>,
  image: PickedImage,
  key: string | null,
  installed: InstalledWorkflows,
): ApiSubmission | ApiRefusal {
  const mode = modeOf(request.endpoint, image)
  const numbers = numbersOf(body, request.bodyType === 'multipart')
  const fieldFailures = parentFailures(mode, body, image, numbers)
  if (fieldFailures.length > 0) return invalidInput(fieldFailures)
  const model = typeof body.model === 'string' && installed.workflowIds(mode).includes(body.model) ? body.model : undefined
  const ignored = ignoredFields(request.endpoint, body)
  if (body.model !== undefined && model === undefined) ignored.push('model')
  const submission = { mode, prompt: body.prompt, ...optionalFields(body, numbers), ...(model ? { workflow_id: model } : {}), ...(key ? { request_key: key } : {}) }
  const answer: ApiSubmission = { ok: true, submission, ignored, requestKey: key, ...(image.file ? { imageField: image.file.field } : {}) }
  if (request.endpoint !== 'videos.create') answer.responseFormat = body.response_format === 'url' ? 'url' : 'b64_json'
  return answer
}

/** The submission fields a request may leave out, each present only when the request sets it. */
function optionalFields(body: Record<string, unknown>, numbers: Numbers): Record<string, unknown> {
  const size = parseSize(body.size) || undefined
  const fields: Record<string, unknown> = {
    negative_prompt: typeof body.negative_prompt === 'string' ? body.negative_prompt : undefined,
    width: size?.width,
    height: size?.height,
    length_s: numbers.length_s,
    seed: numbers.seed,
    steps: numbers.steps,
  }
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))
}

/** Every request field the parent's rules refuse, by its request name, in the parent's order. */
function parentFailures(mode: Mode, body: Record<string, unknown>, image: PickedImage, numbers: Numbers): FieldRule[] {
  const file = image.file
  const verdict = validateSubmission({
    mode,
    prompt: typeof body.prompt === 'string' ? body.prompt : '',
    negativePrompt: typeof body.negative_prompt === 'string' ? body.negative_prompt : undefined,
    inputImage: file
      ? { contentType: sniffContentType(file.bytes.subarray(0, SNIFF_BYTES)), bytes: file.size ?? file.bytes.length, width: 0, height: 0 }
      : null,
    lengthS: numbers.length_s,
    steps: numbers.steps,
    seed: numbers.seed,
  })
  const parent = verdict.accepted ? [] : verdict.fields.map((f) => ({ field: requestName(f.field, image.name), rule: f.rule }))
  return [...parent, ...numbers.failures]
}
