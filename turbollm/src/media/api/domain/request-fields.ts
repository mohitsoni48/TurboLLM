// Field rules of the media API's request mapping that are not the parent's (api-request.ts): which fields each endpoint
// uses, the size, n and response format forms, numeric strings, and the parent's field names mapped back to the
// request's.
import type { MediaApiEndpoint } from './api-route'

/** A refused field by its request name, with the parent's rule it broke. */
export interface FieldRule {
  field: string
  rule: string
}

/** `fields` names every offending field by its request name; `rules` adds the rule each broke, for the message. */
export type ApiRefusal = { ok: false; cause: string; param?: string; fields?: string[]; rules?: FieldRule[] }

/** Fields an endpoint reads; every other body field is ignored and reported (MGAP-C-011.6). */
const USED_FIELDS: Partial<Record<MediaApiEndpoint, readonly string[]>> = {
  'images.generations': ['prompt', 'negative_prompt', 'size', 'seed', 'steps', 'model', 'n', 'response_format', 'stream', 'partial_images'],
  'images.edits': ['prompt', 'negative_prompt', 'size', 'seed', 'steps', 'model', 'n', 'response_format', 'stream', 'partial_images'],
  'videos.create': ['prompt', 'negative_prompt', 'size', 'seed', 'steps', 'model', 'seconds'],
}

export function ignoredFields(endpoint: MediaApiEndpoint, body: Record<string, unknown>): string[] {
  const used = USED_FIELDS[endpoint] ?? []
  return Object.keys(body).filter((field) => !used.includes(field))
}

/** `WIDTHxHEIGHT` as numbers, null for `auto` or no size, or false for any other form. */
export function parseSize(size: unknown): { width: number; height: number } | null | false {
  if (size === undefined || size === 'auto') return null
  const match = typeof size === 'string' ? /^(\d{1,5})x(\d{1,5})$/.exec(size) : null
  if (!match) return false
  return { width: Number(match[1]), height: Number(match[2]) }
}

/** n absent or 1 (as a number, or a numeric string from a form). */
export function nAccepted(n: unknown): boolean {
  return n === undefined || n === 1 || n === '1'
}

/** A parameter the API refuses outright (MGAP-C-014), else null. */
export function refusedParameter(body: Record<string, unknown>): string | null {
  if (body.stream !== undefined && body.stream !== false && body.stream !== 'false') return 'stream'
  if (body.partial_images !== undefined && body.partial_images !== 0 && body.partial_images !== '0') return 'partial_images'
  return null
}

/** A number, or a numeric string where the request allows one (forms, and `seconds` everywhere). */
export function numberField(value: unknown, fromText: boolean): number | undefined | 'not_a_number' {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'number') return value
  if (fromText && typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())) return Number(value)
  return 'not_a_number'
}

/** The request's name of a parent field: the input image by its file part's name, the length as `seconds`. */
export function requestName(parentField: string, imageName: string): string {
  if (parentField === 'input_image') return imageName
  if (parentField === 'length' || parentField === 'length_s') return 'seconds'
  return parentField
}

/** The invalid_input refusal of `fields`, each field named once, `param` the first. */
export function invalidInput(fields: FieldRule[]): ApiRefusal {
  const unique = fields.filter((f, index) => fields.findIndex((other) => other.field === f.field) === index)
  return { ok: false, cause: 'invalid_input', param: unique[0]?.field, fields: unique.map((f) => f.field), rules: unique }
}
