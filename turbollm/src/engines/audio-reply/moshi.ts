import { AudioReplyError, type AudioReplyRuntime } from './types'
import { pcm16ToWav } from './wav'

/** PersonaPlex runs one full model step per persona token before every turn, inside a context ring sized for a short
 *  persona (native/moshi/worker.cpp), so it gets this fixed persona and never the chat transcript in
 *  `req.instructions`. Each recorded turn is answered on its own. */
export const PERSONAPLEX_PERSONA = 'You are a helpful, friendly assistant. Listen to the question and answer it briefly and clearly.'
/** Matches server.mjs and worker.cpp. */
export const PERSONAPLEX_MAX_RECORDING_SECONDS = 30

export const moshiRuntime: AudioReplyRuntime = {
  async reply(baseUrl, req, signal) {
    if (req.input.kind !== 'audio') throw new AudioReplyError('invalid_request', 'PersonaPlex needs a recorded message.')
    const { pcm16, sampleRate } = req.input
    const n = pcm16.length / 2
    if (!n || !Number.isFinite(sampleRate) || sampleRate <= 0) throw new AudioReplyError('invalid_request', 'Invalid audio recording')
    const pcm = sampleRate === 24000 ? pcm16 : Buffer.alloc(Math.round(n * 24000 / sampleRate) * 2)
    if (pcm !== pcm16) {
      for (let i = 0; i < pcm.length / 2; i++) {
        const pos = i * sampleRate / 24000, left = Math.min(Math.floor(pos), n - 1)
        const a = pcm16.readInt16LE(left * 2), b = pcm16.readInt16LE(Math.min(left + 1, n - 1) * 2)
        pcm.writeInt16LE(Math.round(a + (b - a) * (pos - left)), i * 2)
      }
    }
    if (pcm.length > PERSONAPLEX_MAX_RECORDING_SECONDS * 24000 * 2)
      throw new AudioReplyError('invalid_request', `Recording too long: PersonaPlex turns are limited to ${PERSONAPLEX_MAX_RECORDING_SECONDS} seconds. Record a shorter message.`)
    try {
      const resp = await fetch(baseUrl + '/audio-reply', { method: 'POST', signal, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pcm: pcm.toString('base64'), persona: PERSONAPLEX_PERSONA, maxFrames: req.maxOutputTokens }) })
      if (!resp.ok) throw new AudioReplyError('engine_error', 'PersonaPlex: ' + await resp.text())
      const reply = await resp.json() as { text: string; pcm: string }
      const samples = Buffer.from(reply.pcm, 'base64')
      return { status: 'completed', text: reply.text.trim(), audio: { format: 'wav', sampleRate: 24000, data: pcm16ToWav(samples, 24000) } }
    } catch (e) {
      if (signal.aborted) return { status: 'cancelled', text: '', audio: null }
      throw e
    }
  },
}
