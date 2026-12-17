// ReplyVoice (arch 3.4): what the conversation loop reads a reply's voice through. The browser's speaker is one; the
// streamed-audio player (stream-player.ts) is the other. The speaker must satisfy it as it is, with no adapter.
import { describe, expect, it } from 'vitest'
import { speaker } from './tts'
import type { ReplyVoice } from './reply-voice'

describe('ReplyVoice', () => {
  it('is satisfied by the browser speaker as it is', () => {
    const voice: ReplyVoice = speaker
    expect(voice.activeId()).toBeNull()
    expect(typeof voice.lastOutcome).toBe('function')
    const unsubscribe = voice.subscribe(() => {})
    expect(typeof unsubscribe).toBe('function')
    unsubscribe()
    expect(() => voice.stop()).not.toThrow()
  })

  it('can be interrupted, saying what of the reading was heard', () => {
    const voice: ReplyVoice = speaker
    expect(typeof voice.interrupt).toBe('function')
    expect(voice.interrupt?.()).toBeNull()
  })

  it('can be ducked and unducked (plan P3b-4)', () => {
    const voice: ReplyVoice = speaker
    expect(typeof voice.duck).toBe('function')
    expect(typeof voice.unduck).toBe('function')
    expect(() => { voice.duck?.(); voice.unduck?.() }).not.toThrow()
  })
})
