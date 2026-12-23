// turbollm/src/ext/ext-request.ts
//
// Reading an External Chat API request body: the JSON reader, and the shape guards and size caps the two
// message-creating routes (POST /chats/:id/messages and generate) and the message edit share. A guard runs before
// anything assumes a field's type: a body is a bare cast, not a schema, and a non-string reaching `.trim()` or
// `Buffer.byteLength` threw a TypeError that Hono answered as a bare text 500 instead of the error envelope.
import type { Context } from 'hono'
import { MALFORMED_JSON_MESSAGE, readJsonRequest } from '../api/request-body.js'
import { extError } from './errors.js'
import { MAX_ATTACHMENTS, MAX_BODY_BYTES } from './limits.js'

/** The fields a message-creating request may carry. */
export interface MessageFields {
  role?: unknown
  content?: unknown
  owner?: unknown
  attachments?: unknown
  metadata?: Record<string, unknown>
}

/** A message-creating request whose shape guards passed. */
export interface CheckedMessage {
  content?: string
  owner?: string
  attachments?: string[]
  metadata?: Record<string, unknown>
}

/** The request's JSON body: {} when there is none, the parsed value as sent otherwise, and the malformed answer
 *  (type `invalid_request`, code `invalid_input`, RTMD-C-011) when it does not parse (api/request-body.ts decides
 *  which). Read through hono's cached text, which the audit middleware reads again for the actor. */
export async function readExtBody<T>(c: Context): Promise<T | Response> {
  const reading = await readJsonRequest(c.req)
  if (reading.kind === 'malformed') return extError(c, 'invalid_request', 'invalid_input', MALFORMED_JSON_MESSAGE)
  return (reading.kind === 'value' ? reading.value : {}) as T
}

/** The first shape refusal of a message-creating body, in the routes' order: content, attachments, owner, role
 *  (`roles` is what the route accepts: `role` is bound into SQL and replayed to the engine). */
export function messageShapeRefusal(c: Context, b: MessageFields, roles: readonly string[], roleMessage: string): Response | null {
  if (b.content !== undefined && typeof b.content !== 'string') return invalidInput(c, '`content` must be a string.', 'content')
  if (b.attachments !== undefined && !isStringArray(b.attachments)) return invalidInput(c, '`attachments` must be an array of strings.', 'attachments')
  return ownerRefusal(c, b.owner) ?? (b.role !== undefined && !roles.includes(b.role as string) ? invalidInput(c, roleMessage, 'role') : null)
}

/** `owner` reaches `scopeFor`'s `.trim()`: anything but a string is a clean 400. */
export function ownerRefusal(c: Context, owner: unknown): Response | null {
  return owner !== undefined && typeof owner !== 'string' ? invalidInput(c, '`owner` must be a string.', 'owner') : null
}

/** "Type a message or attach a file" (spec 27 §3.2/§5.1), then the caps (§4.1) GET /capabilities advertises, all from
 *  the body alone, before any store I/O, so an over-limit request costs and leaves nothing. */
export function messageContentRefusal(c: Context, content: string, attachments: string[] | undefined, metadata: Record<string, unknown> | undefined): Response | null {
  if (!content && !attachments?.length) return invalidInput(c, 'Type a message or attach a file.', 'content')
  return contentBytesRefusal(c, content) ?? attachmentsRefusal(c, attachments) ?? metadataBytesRefusal(c, metadata)
}

export function contentBytesRefusal(c: Context, content: string): Response | null {
  const bytes = Buffer.byteLength(content, 'utf8')
  return bytes > MAX_BODY_BYTES ? tooLarge(c, `Message content is ${bytes} bytes, exceeding the ${MAX_BODY_BYTES}-byte limit.`, 'content') : null
}

/** The count, then the total size: each attachment is a base64 data URI of any size, so the count alone bounds
 *  nothing. The sum of their byte lengths stands in for the decoded size, capped at MAX_BODY_BYTES too. */
function attachmentsRefusal(c: Context, attachments: string[] | undefined): Response | null {
  if (!attachments) return null
  if (attachments.length > MAX_ATTACHMENTS) return tooLarge(c, `Message has ${attachments.length} attachments, exceeding the ${MAX_ATTACHMENTS}-attachment limit.`, 'attachments')
  const bytes = attachments.reduce((sum, a) => sum + Buffer.byteLength(a, 'utf8'), 0)
  return bytes > MAX_BODY_BYTES ? tooLarge(c, `Attachments total ${bytes} bytes, exceeding the ${MAX_BODY_BYTES}-byte limit.`, 'attachments') : null
}

/** `metadata` is capped too, or an unbounded blob could ride on a small message. */
export function metadataBytesRefusal(c: Context, metadata: Record<string, unknown> | undefined): Response | null {
  if (!metadata) return null
  const bytes = Buffer.byteLength(JSON.stringify(metadata), 'utf8')
  return bytes > MAX_BODY_BYTES ? tooLarge(c, `metadata is ${bytes} bytes, exceeding the ${MAX_BODY_BYTES}-byte limit.`, 'metadata') : null
}

/** A list route's `limit`: undefined when absent or empty (the store's default), NaN when not an integer (`1.5` reached
 *  SQLite's LIMIT and failed as a bare 500). The range is the store's to clamp. */
export function pageLimit(v: string | undefined): number | undefined {
  if (!v) return undefined
  const n = Number(v)
  return Number.isInteger(n) ? n : NaN
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((a) => typeof a === 'string')
}

function invalidInput(c: Context, message: string, param: string): Response {
  return extError(c, 'invalid_request', 'invalid_input', message, { param })
}

function tooLarge(c: Context, message: string, param: string): Response {
  return extError(c, 'invalid_request', 'payload_too_large', message, { status: 413, param })
}
