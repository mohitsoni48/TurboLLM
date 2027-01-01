/** A fresh idempotency key. Not `crypto.randomUUID`: a browser has it only in a secure context, and the app opened over
 *  the LAN on plain http is not one, so every forced /image and /video send threw there. `getRandomValues` is. */
export function requestKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
}
