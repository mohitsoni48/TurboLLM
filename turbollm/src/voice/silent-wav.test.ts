import assert from 'node:assert/strict'
import { test } from 'node:test'
import { silentWav } from './silent-wav'

test('silentWav(1000) is one second of 16 kHz mono 16-bit PCM silence: a 44-byte header and 32,000 zero bytes', async () => {
  const wav = silentWav(1000)
  assert.equal(wav.type, 'audio/wav')
  const bytes = Buffer.from(await wav.arrayBuffer())
  assert.equal(bytes.length, 44 + 32_000)
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF')
  assert.equal(bytes.readUInt32LE(4), 36 + 32_000)
  assert.equal(bytes.toString('ascii', 8, 16), 'WAVEfmt ')
  assert.equal(bytes.readUInt32LE(16), 16)
  assert.equal(bytes.readUInt16LE(20), 1, 'PCM')
  assert.equal(bytes.readUInt16LE(22), 1, 'mono')
  assert.equal(bytes.readUInt32LE(24), 16_000, 'sample rate')
  assert.equal(bytes.readUInt32LE(28), 32_000, 'byte rate')
  assert.equal(bytes.readUInt16LE(32), 2, 'block align')
  assert.equal(bytes.readUInt16LE(34), 16, 'bits per sample')
  assert.equal(bytes.toString('ascii', 36, 40), 'data')
  assert.equal(bytes.readUInt32LE(40), 32_000)
  assert.ok(bytes.subarray(44).every((b) => b === 0))
})

test('silentWav takes another length and sample rate', async () => {
  const bytes = Buffer.from(await silentWav(250, 8000).arrayBuffer())
  assert.equal(bytes.readUInt32LE(24), 8000)
  assert.equal(bytes.readUInt32LE(40), 4000)
})
