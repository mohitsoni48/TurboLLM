import { describe, expect, it } from 'vitest'
import type { AudioMode } from '../../stores/voice'
import { routeClip, type ClipRoute } from './clip-route'

type Row = [modelHears: boolean, modelSpeaks: boolean, sttAvailable: boolean, handsFree: boolean, audioMode: AudioMode, route: ClipRoute]

const MODES: AudioMode[] = ['ask', 'audio', 'text']

/** Rows for every audio mode, all with the same answer. */
const anyMode = (hears: boolean, speaks: boolean, stt: boolean, handsFree: boolean, route: ClipRoute): Row[] =>
  MODES.map((mode) => [hears, speaks, stt, handsFree, mode, route])

/** Today's useVoiceInput `route`, every combination (useVoiceInput.ts before the extraction). */
const TABLE: Row[] = [
  // Hands-free with a model that hears and speaks: always audio, spoken both ways (ADR-485 D2).
  ...anyMode(true, true, true, true, 'audio'),
  ...anyMode(true, true, false, true, 'audio'),
  // A model that hears, and speech-to-text: the saved choice; "ask" becomes text in hands-free (nobody to ask).
  [true, false, true, false, 'ask', 'ask'],
  [true, false, true, false, 'audio', 'audio'],
  [true, false, true, false, 'text', 'text'],
  [true, false, true, true, 'ask', 'text'],
  [true, false, true, true, 'audio', 'audio'],
  [true, false, true, true, 'text', 'text'],
  [true, true, true, false, 'ask', 'ask'],
  [true, true, true, false, 'audio', 'audio'],
  [true, true, true, false, 'text', 'text'],
  // A model that hears and no speech-to-text: audio.
  ...anyMode(true, false, false, false, 'audio'),
  ...anyMode(true, false, false, true, 'audio'),
  ...anyMode(true, true, false, false, 'audio'),
  // A model that does not hear, with speech-to-text: text, whatever else.
  ...anyMode(false, false, true, false, 'text'),
  ...anyMode(false, false, true, true, 'text'),
  ...anyMode(false, true, true, false, 'text'),
  ...anyMode(false, true, true, true, 'text'),
  // Neither: set one up.
  ...anyMode(false, false, false, false, 'setup'),
  ...anyMode(false, false, false, true, 'setup'),
  ...anyMode(false, true, false, false, 'setup'),
  ...anyMode(false, true, false, true, 'setup'),
]

describe('routeClip', () => {
  it('covers all 48 combinations once', () => {
    const keys = new Set(TABLE.map((row) => row.slice(0, 5).join()))

    expect(keys.size).toBe(48)
  })

  it.each(TABLE)('hears %s, speaks %s, stt %s, hands-free %s, mode %s → %s', (modelHears, modelSpeaks, sttAvailable, handsFree, audioMode, route) => {
    expect(routeClip({ modelHears, modelSpeaks, sttAvailable, handsFree, audioMode })).toBe(route)
  })
})
