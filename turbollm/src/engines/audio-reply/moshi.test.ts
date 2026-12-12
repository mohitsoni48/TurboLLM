import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { audioReplyRuntimeFor } from './index'
import { PERSONAPLEX_PERSONA } from './moshi'
import { decodeWavToPcm16Mono } from './wav'

test('moshi sends mono 24 kHz audio and packages the returned clip and transcript for chat persistence', async t => {
  const samples = Buffer.from([0, 0, 10, 0, 20, 0, 30, 0])
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const data = JSON.parse(Buffer.concat(chunks).toString())
    assert.equal(req.url, '/audio-reply')
    assert.equal(Buffer.from(data.pcm, 'base64').length, 4)
    assert.equal(data.persona, PERSONAPLEX_PERSONA)
    assert.equal('instructions' in data, false)
    assert.equal(data.maxFrames, 12)
    res.end(JSON.stringify({ pcm: samples.toString('base64'), text: ' Paris. ' }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  const request = { instructions: 'System: be brief. User: earlier turn. Assistant: earlier reply.', maxOutputTokens: 12, input: { kind: 'audio' as const, pcm16: samples, sampleRate: 48000 } }
  const runtime = audioReplyRuntimeFor('moshi-cpp')!
  const base = 'http://127.0.0.1:' + addr.port
  const reply = await runtime.reply(base, request, new AbortController().signal)
  assert.equal(reply.text, 'Paris.')
  assert.equal(reply.status, 'completed')
  assert.deepEqual(decodeWavToPcm16Mono(reply.audio!.data), { pcm16: samples, sampleRate: 24000 })
  assert.equal((await runtime.reply(base, request, AbortSignal.abort())).status, 'cancelled')
})

test('moshi refuses a recording over 30 seconds before contacting the engine', async () => {
  const runtime = audioReplyRuntimeFor('moshi-cpp')!
  const pcm16 = Buffer.alloc(31 * 24000 * 2)
  await assert.rejects(
    runtime.reply('http://127.0.0.1:9', { instructions: '', maxOutputTokens: 12, input: { kind: 'audio', pcm16, sampleRate: 24000 } }, new AbortController().signal),
    /limited to 30 seconds/,
  )
})
