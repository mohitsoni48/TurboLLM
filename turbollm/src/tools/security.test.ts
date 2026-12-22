// Security hardening tests: SSRF block on fetch_url. run_code confirmation is now
// handled upstream by the tool-call approval gate (execute-with-approval.ts) —
// execRunCode itself always executes.
import assert from 'node:assert/strict'
import type { LookupOptions } from 'node:dns'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, type TestContext } from 'node:test'
import { _setSsrfResolver, checkSsrf, checkedLookup, isPrivateIp } from './security'
import { execFetchUrl, execRunCode, backfillPublishedDates, FETCH_URL_MAX_CHARS } from './builtin'
import type { ResearchResult } from './research-service'

// ── SSRF block ────────────────────────────────────────────────────────────────

test('checkSsrf blocks 192.168.x.x', async () => {
  const err = await checkSsrf('http://192.168.1.1/secret')
  assert.ok(err, 'expected an error for RFC-1918 address')
  assert.match(err!, /blocked/)
})

test('checkSsrf blocks 10.x.x.x', async () => {
  const err = await checkSsrf('http://10.0.0.1/admin')
  assert.ok(err)
  assert.match(err!, /blocked/)
})

test('checkSsrf blocks 172.16-31.x.x', async () => {
  const err = await checkSsrf('http://172.20.0.1/')
  assert.ok(err)
  assert.match(err!, /blocked/)
})

test('checkSsrf blocks 127.x.x.x loopback', async () => {
  const err = await checkSsrf('http://127.0.0.1/admin')
  assert.ok(err)
  assert.match(err!, /blocked/)
})

test('checkSsrf blocks bare hostname without dot (localhost)', async () => {
  const err = await checkSsrf('http://localhost/admin')
  assert.ok(err)
  assert.match(err!, /blocked/)
})

test('checkSsrf blocks bare hostname without dot (internal)', async () => {
  const err = await checkSsrf('http://internal/secret')
  assert.ok(err)
  assert.match(err!, /blocked/)
})

test('checkSsrf allows public URL', async () => {
  const err = await checkSsrf('https://example.com/page')
  assert.strictEqual(err, null)
})

// ── execFetchUrl SSRF integration ─────────────────────────────────────────────

test('execFetchUrl blocks private address end-to-end', async () => {
  const result = await execFetchUrl({ url: 'http://192.168.1.1/secret' })
  assert.match(result, /blocked/)
})

test('execFetchUrl blocks localhost end-to-end', async () => {
  const result = await execFetchUrl({ url: 'http://localhost/admin' })
  assert.match(result, /blocked/)
})

// ── Ranges the block list missed, and redirects that skipped the check ─────────────

test('isPrivateIp: 0.0.0.0/8, CGNAT, IPv6 unique-local/link-local and IPv4-mapped IPv6 are private', () => {
  for (const ip of ['0.0.0.0', '0.1.2.3', '::', '100.64.0.1', '100.127.255.254', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'febf::1',
    '::ffff:127.0.0.1', '::ffff:169.254.169.254', '::ffff:7f00:1', '::FFFF:10.0.0.1']) {
    assert.equal(isPrivateIp(ip), true, ip)
  }
  for (const ip of ['8.8.8.8', '100.63.255.255', '100.128.0.1', '2606:4700::1', 'fec0::1', '::ffff:8.8.8.8']) {
    assert.equal(isPrivateIp(ip), false, ip)
  }
})

test('isPrivateIp: NAT64 (64:ff9b::/96) addresses embedding a private IPv4 are private', () => {
  // A NAT64 gateway forwards 64:ff9b::a.b.c.d to the IPv4 host a.b.c.d, so the embedded address decides.
  for (const ip of ['64:ff9b::7f00:1', '64:ff9b::127.0.0.1', '64:ff9b::a9fe:a9fe', '64:ff9b::169.254.169.254',
    '64:ff9b::a00:1', '64:ff9b::c0a8:101', '64:ff9b::ac14:1', '64:ff9b::6440:1', '64:ff9b::1', '64:ff9b::',
    '64:FF9B::7F00:1']) {
    assert.equal(isPrivateIp(ip), true, ip)
  }
  // Local-use NAT64 (RFC 8215, 64:ff9b:1::/48) is never a public destination.
  assert.equal(isPrivateIp('64:ff9b:1::1'), true)
  assert.equal(isPrivateIp('64:ff9b:1:abcd::7f00:1'), true)
  // An embedded public IPv4 stays reachable, and so do non-NAT64 addresses with a similar prefix.
  for (const ip of ['64:ff9b::808:808', '64:ff9b::8.8.8.8', '64:ff9b::5db8:d822', '2606:4700::1', '64:ff9a::7f00:1']) {
    assert.equal(isPrivateIp(ip), false, ip)
  }
})

test('checkSsrf blocks a name that resolves to a NAT64 address embedding a private IPv4', async (t) => {
  t.after(() => _setSsrfResolver(null))
  _setSsrfResolver(async () => [{ address: '64:ff9b::a9fe:a9fe', family: 6 }])
  assert.match((await checkSsrf('https://nat64.example.com/latest/meta-data'))!, /blocked/)
  _setSsrfResolver(async () => [{ address: '64:ff9b::808:808', family: 6 }])
  assert.strictEqual(await checkSsrf('https://nat64.example.com/'), null)
})

// ── One address, every textual form ───────────────────────────────────────────────

/** The forms a resolver, a library or an operator may write the IPv4-carrying IPv6 addresses in: compressed, expanded,
 *  zero-padded, upper case, with a dotted tail, and with a zone id. */
function textualForms(a: number, b: number, c: number, d: number): string[] {
  const hi = ((a << 8) | b).toString(16)
  const lo = ((c << 8) | d).toString(16)
  const pad = (s: string) => s.padStart(4, '0')
  const v4 = `${a}.${b}.${c}.${d}`
  return [
    `::ffff:${v4}`, `::ffff:${hi}:${lo}`, `::FFFF:${hi.toUpperCase()}:${lo.toUpperCase()}`, `0:0:0:0:0:ffff:${hi}:${lo}`,
    `0000:0000:0000:0000:0000:ffff:${pad(hi)}:${pad(lo)}`, `::ffff:${pad(hi)}:${pad(lo)}`, `0:0:0:0:0:ffff:${v4}`,
    `64:ff9b::${v4}`, `64:ff9b::${hi}:${lo}`, `64:FF9B::${hi.toUpperCase()}:${lo.toUpperCase()}`, `64:ff9b:0:0:0:0:${hi}:${lo}`,
    `0064:ff9b:0000:0000:0000:0000:${pad(hi)}:${pad(lo)}`, `64:ff9b:0:0:0:0:${v4}`, `64:ff9b::${v4}%eth0`,
  ]
}

test('isPrivateIp: an IPv4-mapped or NAT64 address gets its embedded IPv4 address answer, in every textual form', () => {
  let seed = 12345
  const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff)
  const addresses: Array<[number, number, number, number]> = [[127, 0, 0, 1], [10, 0, 0, 1], [172, 16, 0, 1], [172, 31, 255, 254], [172, 32, 0, 1],
    [192, 168, 1, 1], [169, 254, 169, 254], [100, 64, 0, 1], [100, 128, 0, 1], [0, 0, 0, 0], [0, 1, 2, 3], [8, 8, 8, 8], [93, 184, 216, 34]]
  for (let i = 0; i < 20_000; i++) addresses.push([(next() >> 8) & 255, (next() >> 8) & 255, (next() >> 8) & 255, (next() >> 8) & 255])
  // Collect the mismatches and assert once: an assert.equal per check built its message 280,000 times and took ~20 s,
  // long enough to starve the other test files running beside it.
  const wrong: string[] = []
  for (const [a, b, c, d] of addresses) {
    const expected = isPrivateIp(`${a}.${b}.${c}.${d}`)
    for (const form of textualForms(a, b, c, d)) {
      if (isPrivateIp(form) !== expected) wrong.push(`${form} should be ${expected} (${a}.${b}.${c}.${d})`)
    }
  }
  assert.deepEqual(wrong, [])
})

test('isPrivateIp: loopback, unspecified, unique-local and link-local IPv6 are private in every textual form', () => {
  for (const ip of ['0:0:0:0:0:0:0:1', '0000:0000:0000:0000:0000:0000:0000:0001', '::0001', '0:0:0:0:0:0:0:0', '::0', 'FC00:0:0:0:0:0:0:1',
    'FD12:3456:789A::1', 'FE80:0:0:0:0:0:0:1', 'fe80::1%eth0', 'FEBF::1', '64:ff9b:1:0:0:0:0:1', '0064:ff9b:0001::1']) {
    assert.equal(isPrivateIp(ip), true, ip)
  }
  for (const ip of ['2606:4700::1', '2606:4700:0:0:0:0:0:1', 'fec0::1', '::2', '0:0:0:0:0:0:0:2', '64:ff9a::7f00:1', '2001:db8::1']) {
    assert.equal(isPrivateIp(ip), false, ip)
  }
})

// The embedded-IPv4 rule reads exactly groups 0 to 5. One stray non-zero group makes the address an ordinary global
// one again, so these two stay public: a loose bound would read 7f00:1 out of them as 127.0.0.1.
test('isPrivateIp: a stray non-zero group before the embedded IPv4 is not decoded as IPv4-mapped or NAT64', () => {
  for (const ip of ['0:0:0:0:1:ffff:7f00:1', '64:ff9b:0:0:0:1:7f00:1']) assert.equal(isPrivateIp(ip), false, ip)
})

// A resolver prints real IP addresses only. A string that is not one has no range to test, so it must not count as
// public: `::ffff:127.000.000.001` and `010.0.0.1` were both answered "not private".
test('isPrivateIp: a string that is not an IP address is refused', () => {
  for (const ip of ['::ffff:127.000.000.001', '010.0.0.1', '1.2.3', '999.1.1.1', ' 8.8.8.8', '[::1]', 'example.com', '']) {
    assert.equal(isPrivateIp(ip), true, JSON.stringify(ip))
  }
})

test('checkSsrf refuses a resolver answer that is not an IP address', async (t) => {
  t.after(() => _setSsrfResolver(null))
  _setSsrfResolver(async () => [{ address: '::ffff:127.000.000.001', family: 6 }])
  assert.match((await checkSsrf('https://odd.example.com/')) ?? 'allowed', /blocked/)
})

test('checkSsrf blocks 0.0.0.0', async () => {
  assert.match((await checkSsrf('http://0.0.0.0:6996/api/v1/settings'))!, /blocked/)
})

/** A fetch stand-in that implements redirect handling the way the real one does: `follow` (the
 *  default) chases the Location itself, `manual` hands the 3xx back. */
function stubRedirectingFetch(routes: Record<string, () => Response>): { restore: () => void; requested: string[] } {
  const original = globalThis.fetch
  const requested: string[] = []
  const serve = (url: string, init?: RequestInit): Response => {
    requested.push(url)
    const resp = routes[url]?.() ?? new Response('not found', { status: 404 })
    const location = resp.headers.get('location')
    if (location && (init?.redirect ?? 'follow') === 'follow') return serve(new URL(location, url).toString(), init)
    return resp
  }
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => serve(String(input), init)) as typeof fetch
  return { restore: () => { globalThis.fetch = original }, requested }
}

test('execFetchUrl re-checks every redirect hop: a public URL redirecting to loopback is blocked', async () => {
  const stub = stubRedirectingFetch({
    'http://redirector.invalid/x': () => new Response('', { status: 302, headers: { location: 'http://127.0.0.1:6996/api/v1/settings' } }),
    'http://127.0.0.1:6996/api/v1/settings': () => new Response('INTERNAL-SECRET', { headers: { 'content-type': 'text/plain' } }),
  })
  try {
    const result = await execFetchUrl({ url: 'http://redirector.invalid/x' })
    assert.match(result, /blocked/)
    assert.doesNotMatch(result, /INTERNAL-SECRET/)
    assert.deepEqual(stub.requested, ['http://redirector.invalid/x'])
  } finally { stub.restore() }
})

test('execFetchUrl still follows a redirect to another public URL', async () => {
  const stub = stubRedirectingFetch({
    'http://old.invalid/a': () => new Response('', { status: 301, headers: { location: '/b' } }),
    'http://old.invalid/b': () => new Response('moved content', { headers: { 'content-type': 'text/plain' } }),
  })
  try {
    assert.match(await execFetchUrl({ url: 'http://old.invalid/a' }), /moved content/)
  } finally { stub.restore() }
})

test('backfillPublishedDates never follows a search result redirecting to an internal host', async () => {
  const stub = stubRedirectingFetch({
    'http://result.invalid/post': () => new Response('', { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } }),
    'http://169.254.169.254/latest/meta-data/': () => new Response('<meta property="article:published_time" content="2026-01-02">', { headers: { 'content-type': 'text/html' } }),
  })
  try {
    const results = [{ title: 't', url: 'http://result.invalid/post', snippet: '' }] as unknown as ResearchResult[]
    await backfillPublishedDates(results)
    assert.deepEqual(stub.requested, ['http://result.invalid/post'])
    assert.equal(results[0].publishedDate, undefined)
  } finally { stub.restore() }
})

// A real server, so the Location bytes go through fetch()'s own header parsing (which hands them
// over as latin1). Requests are addressed to a .invalid host, which passes the SSRF check, and
// forwarded to the loopback server underneath it.
test('execFetchUrl follows a raw UTF-8 Location header to the UTF-8 path, as fetch() itself does', async () => {
  const server = createServer((req, res) => {
    if (req.url === '/start') {
      // setHeader writes a string as latin1, so this puts the raw UTF-8 bytes on the wire.
      res.writeHead(302, { location: Buffer.from('/café/ü?q=日本', 'utf8').toString('latin1') }).end()
    } else if (req.url === '/start-latin1') {
      // Not valid UTF-8 (a lone E9 byte): followed as before, with é percent-encoded as UTF-8.
      res.writeHead(302, { location: '/caf\xe9' }).end()
    } else {
      res.writeHead(200, { 'content-type': 'text/plain' }).end(`reached ${req.url}`)
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  const original = globalThis.fetch
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input))
    return original(`http://127.0.0.1:${port}${u.pathname}${u.search}`, init)
  }) as typeof fetch
  try {
    const result = await execFetchUrl({ url: 'http://utf8-redirect.invalid/start' })
    assert.match(result, /reached \/caf%C3%A9\/%C3%BC\?q=%E6%97%A5%E6%9C%AC$/)
    assert.match(await execFetchUrl({ url: 'http://utf8-redirect.invalid/start-latin1' }), /reached \/caf%C3%A9$/)
  } finally {
    globalThis.fetch = original
    server.close()
  }
})

// ── The connection connects only to addresses that pass the check ───────────────────────────
//
// checkSsrf resolved a host and fetch() resolved it again to connect, so a name answering a public address to the
// check and 127.0.0.1 to the connection (DNS rebinding), or one whose lookup failed at the check, reached loopback.
// Each case runs a real loopback server, which must receive nothing, and a resolver giving a name its answers in turn.

const BLOCKED = 'Error: fetch_url blocked — private/loopback addresses are not allowed'

/** Resolves each name to its next answer (the last one repeats; an Error is thrown), and lists the names asked. */
function resolveInTurn(answers: Record<string, Array<string | Error>>): string[] {
  const asked: string[] = []
  _setSsrfResolver(async (hostname) => {
    asked.push(hostname)
    const list = answers[hostname] ?? []
    const answer = list.length > 1 ? list.shift() : list[0]
    if (answer === undefined || answer instanceof Error) throw answer ?? new Error(`getaddrinfo ENOTFOUND ${hostname}`)
    return [{ address: answer, family: answer.includes(':') ? 6 : 4 }]
  })
  return asked
}

async function loopbackServer(t: TestContext): Promise<{ port: number; requests: string[] }> {
  const requests: string[] = []
  const server = createServer((req, res) => {
    requests.push(req.url ?? '')
    res.writeHead(200, { 'content-type': 'text/plain' }).end('INTERNAL-SECRET')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    _setSsrfResolver(null)
    server.close()
  })
  return { port: (server.address() as AddressInfo).port, requests }
}

test('execFetchUrl: a name answering a public address to the check and 127.0.0.1 to the connection is blocked', async (t) => {
  const { port, requests } = await loopbackServer(t)
  const asked = resolveInTurn({ 'rebind.invalid': ['203.0.113.7', '127.0.0.1'] })
  assert.equal(await execFetchUrl({ url: `http://rebind.invalid:${port}/secret` }), BLOCKED)
  assert.deepEqual(requests, [])
  assert.deepEqual(asked, ['rebind.invalid', 'rebind.invalid'], 'checked, then resolved again by the connection')
})

test('execFetchUrl: a name whose lookup fails at the check is still checked when the connection resolves it', async (t) => {
  const { port, requests } = await loopbackServer(t)
  resolveInTurn({ 'flaky.invalid': [new Error('getaddrinfo ENOTFOUND flaky.invalid'), '127.0.0.1'] })
  assert.equal(await execFetchUrl({ url: `http://flaky.invalid:${port}/secret` }), BLOCKED)
  assert.deepEqual(requests, [])
})

test('execFetchUrl: an IPv4-mapped IPv6 loopback answer to the connection is blocked', async (t) => {
  const { port, requests } = await loopbackServer(t)
  resolveInTurn({ 'mapped.invalid': ['203.0.113.7', '::ffff:127.0.0.1'] })
  assert.equal(await execFetchUrl({ url: `http://mapped.invalid:${port}/secret` }), BLOCKED)
  assert.deepEqual(requests, [])
})

test('execFetchUrl: a redirect hop\'s connection is checked too', async (t) => {
  const { port, requests } = await loopbackServer(t)
  resolveInTurn({ 'start.invalid': ['203.0.113.7'], 'hop.invalid': ['203.0.113.8', '127.0.0.1'] })
  // The first hop answers from a stand-in; the second goes to the real fetch, as fetchWithSsrfCheck asks it to.
  const original = globalThis.fetch
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => String(input) === 'http://start.invalid/'
    ? Promise.resolve(new Response('', { status: 302, headers: { location: `http://hop.invalid:${port}/secret` } }))
    : original(input, init)) as typeof fetch
  try {
    assert.equal(await execFetchUrl({ url: 'http://start.invalid/' }), BLOCKED)
    assert.deepEqual(requests, [])
  } finally {
    globalThis.fetch = original
  }
})

test('checkedLookup gives a connection the checked addresses in the form it asks for', async (t) => {
  t.after(() => _setSsrfResolver(null))
  resolveInTurn({ 'public.invalid': ['203.0.113.7'] })
  const lookup = (options: LookupOptions) =>
    new Promise<unknown[]>((resolve) => checkedLookup('public.invalid', options, (...args) => resolve(args)))
  // Node 20 and later ask for every address (autoSelectFamily), Node 18 (the Android app's) for one.
  assert.deepEqual(await lookup({ all: true, family: 0 }), [null, [{ address: '203.0.113.7', family: 4 }]])
  assert.deepEqual(await lookup({ family: 0 }), [null, '203.0.113.7', 4])
})

// A lookup that finds no address: Node's own fails with ENOTFOUND. checkedLookup read the first address of none, threw
// in its promise's handler (an unhandled rejection, which ends the daemon) and never answered the connection; asked
// for every address, it answered an empty list.
test('checkedLookup answers a lookup that finds no address with ENOTFOUND, as getaddrinfo does', async (t) => {
  t.after(() => _setSsrfResolver(null))
  _setSsrfResolver(async () => [])
  const lookup = (options: LookupOptions) => Promise.race([
    new Promise<unknown[]>((resolve) => checkedLookup('none.invalid', options, (...args) => resolve(args))),
    new Promise<string>((resolve) => setTimeout(resolve, 2000, 'no answer within 2 s').unref()),
  ])
  for (const options of [{ all: true, family: 0 }, { family: 0 }]) {
    const answer = await lookup(options)
    assert.ok(Array.isArray(answer), `${JSON.stringify(options)}: ${answer}`)
    const [err, address] = answer as [NodeJS.ErrnoException | null, unknown]
    assert.ok(err instanceof Error, `${JSON.stringify(options)}: answered ${JSON.stringify(answer)}`)
    assert.equal(err.code, 'ENOTFOUND')
    assert.equal(err.message, 'getaddrinfo ENOTFOUND none.invalid')
    assert.equal(address, '')
  }
})

// fetch_url used to buffer the whole body (resp.text()) before cutting it to FETCH_URL_MAX_CHARS.
test('execFetchUrl stops reading a huge body at its byte cap and reports the page as truncated', async () => {
  const original = globalThis.fetch
  const chunk = new TextEncoder().encode('a'.repeat(64 * 1024))
  let pulled = 0
  globalThis.fetch = (async () => new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled >= 64 * 1024 * 1024) { controller.close(); return }
      pulled += chunk.byteLength
      controller.enqueue(chunk)
    },
  }), { headers: { 'content-type': 'text/plain' } })) as typeof fetch
  try {
    const result = await execFetchUrl({ url: 'http://big.invalid/file' })
    assert.ok(pulled < 8 * 1024 * 1024, `read ${pulled} bytes of a 64 MB body`)
    assert.ok(result.length <= FETCH_URL_MAX_CHARS)
    assert.match(result, /\[truncated:/)
  } finally { globalThis.fetch = original }
})

// ── run_code always executes (gating happens upstream) ───────────────────────────

test('execRunCode executes normally', async () => {
  const result = await execRunCode({ code: 'return 1 + 1' })
  assert.strictEqual(result, '2')
})
