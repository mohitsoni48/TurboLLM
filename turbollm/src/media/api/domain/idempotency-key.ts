// The Idempotency-Key header (MGAP-C-050.4): 1 to value:mgap.idempotency_key.max_chars printable ASCII characters.

export const IDEMPOTENCY_KEY_MAX_CHARS = 255

const PRINTABLE = /^[\x20-\x7e]+$/

/** No header is no key; a header that is empty, too long or not printable is refused. */
export function checkIdempotencyKey(header: string | undefined): { ok: true; key: string | null } | { ok: false } {
  if (header === undefined) return { ok: true, key: null }
  if (header.length < 1 || header.length > IDEMPOTENCY_KEY_MAX_CHARS || !PRINTABLE.test(header)) return { ok: false }
  return { ok: true, key: header }
}
