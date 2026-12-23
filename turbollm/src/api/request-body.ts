// The request-parsing layer of the chat, Code and External Chat API routes (route-modules RTMD-C-106): a JSON body is
// read as its parsed value, as empty (no body or zero bytes, which each route reads as `{}` as before), or as
// malformed, which each route group answers in its own envelope (RTMD-C-011). The shared reader other /api/v1 modules
// use (api/http.ts body()) is not this one and keeps reading a malformed body as `{}` (RTMD-C-011.7).

export type BodyReading = { kind: 'value'; value: unknown } | { kind: 'empty' } | { kind: 'malformed' }

export type CappedBodyReading = BodyReading | { kind: 'too_large' }

/** Where a body's text comes from: a fetch `Request`, or hono's `c.req`, whose cached text a later reader of the same
 *  request (the External Chat API audit's actor lookup) reads again without consuming the stream twice. */
export interface JsonRequestSource {
  text(): Promise<string>
}

/** What a route answers a body that is not JSON with (`string:rtmd.error.malformed_json`). */
export const MALFORMED_JSON_MESSAGE = 'The request body is not valid JSON.'

/** The request's body as one reading. Whitespace only, `NaN` or text after the value is malformed: only a body with
 *  no bytes at all is empty. A JSON `null` or array is a value; what a route makes of it is the route's own rule. */
export async function readJsonRequest(request: JsonRequestSource): Promise<BodyReading> {
  return readingOf(await request.text())
}

/** The body read within `max` bytes, or `too_large` once it runs past: a declared length over the cap is refused
 *  unread, and a body with no length (chunked) is cut off as it streams. Reads the original request rather than a
 *  limited copy (hono's bodyLimit replaces `c.req.raw`): holdTurn finds the caller by that object, so a copy would
 *  leave a running turn that revoking the caller's way in no longer stops. */
export async function readCappedJsonRequest(req: Request, max: number): Promise<CappedBodyReading> {
  const declared = Number(req.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > max) return { kind: 'too_large' }
  if (!req.body) return { kind: 'empty' }
  const text = await readWithin(req.body, max)
  return text === null ? { kind: 'too_large' } : readingOf(text)
}

/** The capped reading in the shape the existing chat route suite pins (kept as it was by RTMD-C-002): the fields
 *  within the cap, `{}` for no body or one that does not parse, `ok: false` past the cap. No route reads through it:
 *  a route answers a malformed body (RTMD-C-011), which this shape cannot tell from an empty one. */
export async function readCappedJson(req: Request, max: number): Promise<{ ok: true; value: unknown } | { ok: false }> {
  const reading = await readCappedJsonRequest(req, max)
  if (reading.kind === 'too_large') return { ok: false }
  return { ok: true, value: reading.kind === 'value' ? reading.value : {} }
}

/** The stream's text, or null once it passes `max` bytes (the rest is cancelled, never buffered). */
async function readWithin(body: ReadableStream<Uint8Array>, max: number): Promise<string | null> {
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let seen = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return Buffer.concat(chunks).toString('utf8')
    seen += value.byteLength
    if (seen > max) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
}

function readingOf(text: string): BodyReading {
  if (text.length === 0) return { kind: 'empty' }
  try {
    return { kind: 'value', value: JSON.parse(text) }
  } catch (error) {
    if (error instanceof SyntaxError) return { kind: 'malformed' }
    throw error
  }
}
