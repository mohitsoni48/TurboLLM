// The identity of an image request for reattaching a retry without a key (MGAP-C-031.6, MGAP-C-109): the endpoint, the
// caller, the fields that reach the job plus `n`, and the uploaded image's digest. An absent field is kept distinct
// from every value, null and the empty string included. Memory only, never persisted.

/** The request fields that change the job (and `n`); every other field leaves the fingerprint as it is. */
const FINGERPRINT_FIELDS = ['prompt', 'negative_prompt', 'size', 'seed', 'steps', 'model', 'n'] as const

export function requestFingerprint(endpoint: string, callerIdentity: string, fields: Record<string, unknown>, imageDigest: string | null): string {
  const present = FINGERPRINT_FIELDS.filter((name) => Object.hasOwn(fields, name)).map((name) => [name, fields[name]])
  return JSON.stringify([endpoint, callerIdentity, imageDigest, present])
}
