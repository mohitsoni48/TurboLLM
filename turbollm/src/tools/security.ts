// Security hardening for built-in tools.
// SSRF block: rejects private/loopback destinations before fetch_url executes, and again as each of its connections
// resolves its host (checkedLookup).
import type { LookupAddress, LookupOptions } from 'node:dns'
import { lookup } from 'node:dns/promises'
import { isIP, isIPv6, type LookupFunction } from 'node:net'
import { Agent } from 'undici'

/** RFC-1918, loopback, link-local and CGNAT IPv4 ranges to block. IPv6 is decided in {@link isPrivateIp}. */
const PRIVATE_RANGES: Array<(ip: string) => boolean> = [
  // 127.0.0.0/8
  (ip) => /^127\./.test(ip),
  // 0.0.0.0/8 — connecting to the unspecified address reaches this host on Linux/macOS
  (ip) => /^0\./.test(ip),
  // 10.0.0.0/8
  (ip) => /^10\./.test(ip),
  // 172.16.0.0/12
  (ip) => { const m = ip.match(/^172\.(\d+)\./) ; return !!m && +m[1] >= 16 && +m[1] <= 31 },
  // 192.168.0.0/16
  (ip) => /^192\.168\./.test(ip),
  // 169.254.0.0/16 link-local
  (ip) => /^169\.254\./.test(ip),
  // 100.64.0.0/10 carrier-grade NAT (also Tailscale's address space)
  (ip) => { const m = ip.match(/^100\.(\d+)\./); return !!m && +m[1] >= 64 && +m[1] <= 127 },
]

/** The eight 16-bit groups of an IPv6 address written in any form (compressed or expanded, zero-padded, upper case,
 *  with a dotted IPv4 tail or a `%zone`), or null when `ip` is not IPv6. Reading the numbers rather than matching the
 *  text gives one address one answer, whatever form a resolver prints it in. */
function ipv6Groups(ip: string): number[] | null {
  if (!isIPv6(ip)) return null
  let text = ip.split('%')[0]
  const tail = text.match(/^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
  if (tail) text = `${tail[1]}${((+tail[2] << 8) | +tail[3]).toString(16)}:${((+tail[4] << 8) | +tail[5]).toString(16)}`
  const [head, rest] = text.split('::')
  const front = head ? head.split(':') : []
  const back = rest ? rest.split(':') : []
  const groups = rest === undefined ? front : [...front, ...Array<string>(8 - front.length - back.length).fill('0'), ...back]
  return groups.map((g) => parseInt(g, 16))
}

/** Exported for its tests. */
export function isPrivateIp(ip: string): boolean {
  // Fail closed: a string that is not an IP address has no range to test, so nothing shows it is public.
  if (!isIP(ip)) return true
  const g = ipv6Groups(ip)
  if (!g) return PRIVATE_RANGES.some((fn) => fn(ip))
  const zero = (from: number, to: number) => g.slice(from, to).every((x) => x === 0)
  // An IPv4-mapped address (an AAAA answer of `::ffff:127.0.0.1`) connects to the embedded IPv4 host, and so does a
  // NAT64 gateway's 64:ff9b::/96 (RFC 6052): `64:ff9b::7f00:1` is 127.0.0.1, `64:ff9b::a9fe:a9fe` the cloud metadata
  // address. The embedded address is tested against the IPv4 ranges.
  const mapped = zero(0, 5) && g[5] === 0xffff
  const nat64 = g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6)
  if (mapped || nat64) return PRIVATE_RANGES.some((fn) => fn(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`))
  // 64:ff9b:1::/48 local-use NAT64 (RFC 8215): never a public destination
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return true
  // :: (the unspecified address reaches this host on Linux/macOS) and ::1 (loopback)
  if (zero(0, 7)) return g[7] <= 1
  // fc00::/7 unique-local and fe80::/10 link-local
  return (g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80
}

const BLOCKED = 'Error: fetch_url blocked — private/loopback addresses are not allowed'

/** Every address a host name has, as Node's lookup gives them; `options` are the family and hints a connection asks
 *  for. */
type Resolve = (hostname: string, options: LookupOptions) => Promise<LookupAddress[]>
const systemResolve: Resolve = (hostname, options) => lookup(hostname, { ...options, all: true })
let resolveHost: Resolve = systemResolve

/** For tests: resolve host names with `resolve` instead of the system's resolver (null restores it). */
export function _setSsrfResolver(resolve: Resolve | null): void {
  resolveHost = resolve ?? systemResolve
}

/**
 * Checks whether the given http/https URL targets a private or loopback address.
 * Returns an error string if blocked, or null if the URL is safe to fetch.
 * Bare hostnames (no dot in the hostname) are always blocked.
 */
export async function checkSsrf(url: string): Promise<string | null> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }

  const hostname = parsed.hostname

  // Block bare hostnames (no dot = likely an internal alias like "localhost", "internal").
  if (!hostname.includes('.')) {
    return BLOCKED
  }

  // Resolve the hostname and check every returned address.
  let addresses: string[]
  try {
    const results = await resolveHost(hostname, {})
    addresses = results.map((r) => r.address)
  } catch {
    // DNS resolution failed: let the fetch fail naturally. If its own lookup succeeds, checkedLookup checks that.
    return null
  }

  for (const addr of addresses) {
    if (isPrivateIp(addr)) {
      return BLOCKED
    }
  }

  return null
}

/** checkedLookup's refusal, which fetchWithSsrfCheck answers with checkSsrf's error text. */
class PrivateAddressError extends Error {}

/**
 * The lookup of each connection fetchWithSsrfCheck makes, so it connects only to addresses checked here. checkSsrf
 * resolves the host once and fetch() resolved it again to connect: a name answering a public address to the first
 * and 127.0.0.1 to the second (DNS rebinding) reached the daemon's own API, and so did a name whose first lookup
 * failed. An IP literal is connected to without a lookup; checkSsrf has checked it. An answer of no address fails
 * as Node's own lookup does, with ENOTFOUND. Exported for its tests.
 */
export const checkedLookup: LookupFunction = (hostname, options, callback) => {
  resolveHost(hostname, options).then(
    (addresses) => {
      if (addresses.length === 0) callback(Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND', hostname }), '')
      else if (addresses.some((a) => isPrivateIp(a.address))) callback(new PrivateAddressError(BLOCKED), '')
      else if (options.all) callback(null, addresses)
      else callback(null, addresses[0].address, addresses[0].family)
    },
    (e: NodeJS.ErrnoException) => callback(e, ''),
  )
}

/** fetch_url's connections, each resolving its host through checkedLookup (on every redirect hop). An undici Agent,
 *  which the runtime's fetch takes as it takes server.ts's global one; its types are the package's, not fetch's. */
const checkedDispatcher = new Agent({ connect: { lookup: checkedLookup } }) as unknown as RequestInit['dispatcher']

/** Whether fetch() failed because checkedLookup refused the address: the error is fetch's "fetch failed", with
 *  the refusal as its cause. */
function refusedByLookup(e: unknown): boolean {
  for (let c = e, depth = 0; c instanceof Error && depth < 4; c = c.cause, depth++) {
    if (c instanceof PrivateAddressError) return true
  }
  return false
}

/** Redirect hops followed (each one re-checked) before giving up. */
const MAX_REDIRECTS = 5

/**
 * fetch() hands header values over one char per byte (latin1), so a server sending a raw UTF-8
 * Location (`/café` as the bytes C3 A9) reads as `/cafÃ©`, which new URL() would percent-encode
 * into a different path. fetch()'s own follow re-decodes such a value as UTF-8, as browsers do;
 * this does the same. A value that isn't a valid UTF-8 byte string that way (a runtime that already
 * decoded it, or a latin1 Location) is kept as it is.
 */
function decodeLocation(location: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: checking for non-ASCII/non-Latin1 bytes is the point of this guard
  if (!/[^\x20-\x7e]/.test(location) || /[^\x00-\xff]/.test(location)) return location
  const bytes = Buffer.from(location, 'latin1')
  const utf8 = bytes.toString('utf8')
  // Invalid UTF-8 decodes to U+FFFD, which doesn't encode back to the same bytes. (Not
  // TextDecoder's `fatal`, which a Node built without ICU refuses.)
  return Buffer.from(utf8, 'utf8').equals(bytes) ? utf8 : location
}

/**
 * `fetch()` with the SSRF check applied to EVERY hop. fetch's default `redirect: 'follow'` checks
 * nothing after the first URL, so a public page answering `302 Location: http://127.0.0.1:<port>/…`
 * (or a cloud metadata address) would have that internal response fetched and returned. Redirects
 * are therefore followed by hand, and each Location is checked before it is requested.
 * Returns the final response, or checkSsrf's error string when a hop is blocked; throws like
 * fetch() does on a network error, and on too many redirects.
 */
export async function fetchWithSsrfCheck(url: string, init: RequestInit): Promise<Response | string> {
  let current = url
  for (let hop = 0; ; hop++) {
    const blocked = await checkSsrf(current)
    if (blocked) return blocked
    let resp: Response
    try {
      resp = await fetch(current, { ...init, redirect: 'manual', dispatcher: checkedDispatcher })
    } catch (e) {
      if (refusedByLookup(e)) return BLOCKED
      throw e
    }
    const location = resp.status >= 300 && resp.status < 400 ? resp.headers.get('location') : null
    if (!location) return resp
    await resp.body?.cancel().catch(() => {})
    if (hop >= MAX_REDIRECTS) throw new Error(`more than ${MAX_REDIRECTS} redirects`)
    current = new URL(decodeLocation(location), current).toString()
    // fetch() would happily read a data: URL; the automatic follow only ever allowed http(s).
    if (!/^https?:$/.test(new URL(current).protocol)) throw new Error('redirected to a non-HTTP URL')
  }
}
