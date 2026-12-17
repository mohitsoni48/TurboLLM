import { describe, expect, it } from 'vitest'
import { parseFromWorker, type FromWorker } from './protocol'

const validMessages: FromWorker[] = [
  { type: 'ready', vad: 'silero', turn: 'smart-turn' },
  { type: 'ready', vad: 'energy', turn: 'silence' },
  { type: 'degraded', what: 'vad' },
  { type: 'degraded', what: 'turn-model' },
  { type: 'speech-start', at: 1250 },
  { type: 'turn-end', clip: new ArrayBuffer(44), speechMs: 900, at: 4200 },
  { type: 'clip-empty' },
  { type: 'stats', vadMs: 0.3, turnMs: 96 },
  { type: 'stats', vadMs: 0.3, turnMs: null },
]

describe('parseFromWorker', () => {
  it.each(validMessages.map((message) => [message.type, message] as const))('accepts a valid %s', (_, message) => {
    expect(parseFromWorker(message)).toEqual(message)
  })

  it.each([
    ['not an object', 'ready'],
    ['null', null],
    ['an unknown type', { type: 'barge-in', at: 1 }],
    ['ready with an unknown detector', { type: 'ready', vad: 'webrtc', turn: 'smart-turn' }],
    ['ready without its turn model', { type: 'ready', vad: 'silero' }],
    ['degraded naming an unknown part', { type: 'degraded', what: 'mic' }],
    ['speech-start without a time', { type: 'speech-start' }],
    ['speech-start with a string time', { type: 'speech-start', at: '12' }],
    ['turn-end with a non-ArrayBuffer clip', { type: 'turn-end', clip: new Uint8Array(4), speechMs: 1, at: 2 }],
    ['turn-end without speechMs', { type: 'turn-end', clip: new ArrayBuffer(4), at: 2 }],
    ['stats without vadMs', { type: 'stats', turnMs: 3 }],
    ['stats with a string turnMs', { type: 'stats', vadMs: 1, turnMs: 'fast' }],
  ])('returns null for %s', (_, data) => {
    expect(parseFromWorker(data)).toBeNull()
  })
})
