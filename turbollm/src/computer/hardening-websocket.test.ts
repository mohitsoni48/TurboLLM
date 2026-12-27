import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import type { OwnAddressList } from './net-address'
import { isLocalGatewayHost, isLocalWebSocketOrigin, readLocalConnectPrelude } from './websocket-origin'

// The WebSocket gate's own hard cases: which origins and destinations count as
// local, and what the first message on a forwarded connection is read as.

const own: OwnAddressList = { appPort: 6996, enginePorts: [6997], publishedHosts: [], machineNames: ['mac.local', 'box'] }
const local = async () => ['127.0.0.1']
const remote = async () => ['93.184.216.34']

test('an origin is local only when every address behind it is, and the serialized form matches', async () => {
  const cases: Array<[string | undefined, (host: string) => Promise<string[]>, boolean, string]> = [
    [undefined, local, false, 'no origin'],
    ['null', local, false, 'the null origin'],
    ['', local, false, 'empty'],
    ['file:///tmp/x', local, false, 'file'],
    ['http://localhost:5173', local, true, 'localhost'],
    ['http://localhost:5173/', local, false, 'trailing slash is not the serialized origin'],
    ['HTTP://LOCALHOST:5173', local, false, 'only the serialized form is accepted, so an odd one is refused'],
    ['http://127.0.0.1:5173', local, true, 'loopback'],
    ['http://[::1]:5173', local, true, 'ipv6 loopback'],
    ['http://192.168.1.5:5173', local, true, 'private address'],
    ['http://mac.local:5173', local, true, 'resolves local'],
    ['http://mac.local:5173', remote, false, 'resolves remote'],
    ['http://mac.local:5173', async () => ['127.0.0.1', '93.184.216.34'], false, 'mixed answers'],
    ['http://mac.local:5173', async () => [], false, 'no answers'],
    ['http://mac.local:5173', async () => { throw new Error('dns down') }, false, 'resolver failure'],
    ['http://mac.local:5173', async () => ['not-an-address'], false, 'garbage address'],
    ['http://127.0.0.1.evil.example:5173', remote, false, 'lookalike name'],
    ['http://localhost:5173@evil.example', local, false, 'userinfo trick'],
    ['https://evil.example', remote, false, 'remote https'],
    ['http://[::ffff:127.0.0.1]:5173', local, false, 'a mapped address is re-serialized, so it is refused'],
    ['http://localhost.evil.example:5173', remote, false, 'localhost as a label'],
    [`http://${'a'.repeat(5000)}:5173`, remote, false, 'absurd length'],
  ]
  for (const [origin, resolver, expected, name] of cases) {
    assert.equal(await isLocalWebSocketOrigin(origin, own, resolver), expected, name)
  }
})

test('the gateway destination rule accepts inward names and this machine, and nothing else', () => {
  assert.equal(isLocalGatewayHost('localhost', own), true)
  assert.equal(isLocalGatewayHost('127.0.0.1', own), true)
  assert.equal(isLocalGatewayHost('192.168.1.5', own), true)
  assert.equal(isLocalGatewayHost('10.0.0.7', own), true)
  assert.equal(isLocalGatewayHost('example.com', own), false)
  assert.equal(isLocalGatewayHost('8.8.8.8', own), false)
})

/** The reader is given a tick to attach its listeners, the way a real socket delivers data after the call. */
async function prelude(chunks: Buffer[], head = Buffer.alloc(0)): Promise<{ kind: string; origin?: string } | null> {
  const socket = new PassThrough()
  const promise = readLocalConnectPrelude(socket, head)
  await new Promise((resolve) => setImmediate(resolve))
  for (const chunk of chunks) socket.write(chunk)
  return promise
}

test('only a plain WebSocket upgrade is read as one, and everything else is refused or passed as opaque TLS', async () => {
  const upgrade = (headers: string) => Buffer.from(`GET /v1/chat HTTP/1.1\r\n${headers}\r\n\r\n`, 'latin1')
  const withOrigin = await prelude([upgrade('Host: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nOrigin: http://localhost:5173')])
  assert.deepEqual(withOrigin && { kind: withOrigin.kind, origin: withOrigin.origin }, { kind: 'websocket', origin: 'http://localhost:5173' })
  const connectionList = await prelude([upgrade('Upgrade: WebSocket\r\nConnection: keep-alive, Upgrade')])
  assert.equal(connectionList?.kind, 'websocket')
  const tls = await prelude([Buffer.from([0x16, 0x03, 0x01, 0x00, 0x2f, 0x01, 0x00, 0x00])])
  assert.equal(tls?.kind, 'opaque')
  for (const [chunks, name] of [
    [[upgrade('Upgrade: websocket')], 'no connection header'],
    [[upgrade('Connection: Upgrade')], 'no upgrade header'],
    [[upgrade('Upgrade: websocket\r\nConnection: close')], 'connection close'],
    [[upgrade('Upgrade: websocket\r\nConnection: Upgrade\r\nOrigin: http://a\r\nOrigin: http://b')], 'duplicate header'],
    [[Buffer.from('POST / HTTP/1.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n', 'latin1')], 'not a GET'],
    [[Buffer.from('GET / HTTP/1.0\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n', 'latin1')], 'http/1.0'],
    [[Buffer.from('GET / HTTP/1.1\r\nbroken header line\r\n\r\n', 'latin1')], 'malformed header'],
    [[Buffer.from('CONNECT example.com:443 HTTP/1.1\r\n\r\n', 'latin1')], 'a connect request'],
    [[Buffer.from([0x16, 0x02, 0x01, 0x00, 0x2f])], 'not a tls 1.x record'],
  ] as Array<[Buffer[], string]>) {
    assert.equal(await prelude(chunks), null, name)
  }
  // Headers that never end, and a socket that closes before a header arrives.
  assert.equal(await prelude([Buffer.from(`GET / HTTP/1.1\r\n${'X: y\r\n'.repeat(4000)}`, 'latin1')]), null)
  // Plaintext that never completes and never closes is refused once the prelude timeout runs out.
  const stalled = new PassThrough()
  const keepAlive = setInterval(() => {}, 250)
  const stalledResult = readLocalConnectPrelude(stalled, Buffer.alloc(0))
  await new Promise((resolve) => setImmediate(resolve))
  stalled.write(Buffer.from('partial header with no end', 'latin1'))
  assert.equal(await stalledResult, null)
  clearInterval(keepAlive)

  const closed = new PassThrough()
  const pending = readLocalConnectPrelude(closed, Buffer.alloc(0))
  await new Promise((resolve) => setImmediate(resolve))
  closed.end()
  assert.equal(await pending, null)
})
