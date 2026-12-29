import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import type { OwnAddressList } from './net-address'
import { isLocalWebSocketOrigin, readLocalConnectPrelude } from './websocket-origin'

const own: OwnAddressList = { appPort: 6996, enginePorts: [], publishedHosts: [], machineNames: ['devbox'] }

const answers: Record<string, string[]> = {
  'local.example': ['192.168.10.5', 'fd00::1'],
  'mixed.example': ['192.168.10.5', '203.0.113.5'],
  'public.example': ['203.0.113.5'],
}
const resolveOrigin = async (host: string) => answers[host] ?? []

test('local WebSocket origins include local literals and exclusively local resolved names', async () => {
  for (const origin of ['http://127.0.0.1:6997', 'http://localhost:6997', 'https://[fd00::1]', 'https://local.example']) {
    assert.equal(await isLocalWebSocketOrigin(origin, own, resolveOrigin), true, origin)
  }
})

test('local WebSocket origins require a single attributable HTTP(S) origin', async () => {
  for (const origin of [undefined, 'null', 'file://localhost', 'https://local.example/path', 'http://user@localhost', 'https://public.example', 'https://mixed.example', 'https://unknown.example']) {
    assert.equal(await isLocalWebSocketOrigin(origin, own, resolveOrigin), false, origin)
  }
  assert.equal(await isLocalWebSocketOrigin('https://local.example', own, async () => { throw new Error('no DNS') }), false)
})

test('reads a fragmented local WebSocket upgrade and preserves its bytes for forwarding', async () => {
  const socket = new PassThrough()
  const head = Buffer.from('GET / HTTP/1.1\r\nHost: localhost:6997\r\n')
  const header = Buffer.from('Origin: http://localhost:6997\r\nConnection: keep-alive, Upgrade\r\nUpgrade: websocket\r\n\r\n')
  const pending = readLocalConnectPrelude(socket, head)
  socket.write(header.subarray(0, header.length - 1))
  await new Promise<void>((resolve) => setImmediate(resolve))
  socket.write(header.subarray(header.length - 1))
  assert.deepEqual(await pending, { kind: 'websocket', origin: 'http://localhost:6997', bytes: Buffer.concat([head, header]) })
  socket.destroy()
})

test('keeps ordinary TLS opaque, and cannot wait indefinitely for oversized plaintext headers', async () => {
  const encrypted = new PassThrough()
  const prefix = Buffer.from([0x16, 3, 1, 0, 1, 1])
  assert.deepEqual(await readLocalConnectPrelude(encrypted, prefix), { kind: 'opaque', bytes: prefix })
  encrypted.destroy()
  const oversized = new PassThrough()
  assert.equal(await readLocalConnectPrelude(oversized, Buffer.alloc(16 * 1024, 65)), null)
  oversized.destroy()
})
