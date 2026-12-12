import { describe, it, expect } from 'vitest'
import type { AudioMode, ReadAloud } from '../../stores/voice'
import { handsFreeOverrides, type VoiceChoices } from './hands-free-overrides'

const matching: VoiceChoices = { audioMode: 'text', autoStop: true, autoSend: true, readAloud: 'always' }
const plain = { modelHearsAndSpeaks: false }
const speaking = { modelHearsAndSpeaks: true }

function overrideOf(choices: Partial<VoiceChoices>, ctx = plain, setting: string = 'audioMode') {
  return handsFreeOverrides({ ...matching, ...choices }, ctx).find((o) => o.setting === setting)
}

describe('handsFreeOverrides', () => {
  it('returns nothing when every choice already matches what a conversation does', () => {
    expect(handsFreeOverrides(matching, plain)).toEqual([])
  })

  it.each<[AudioMode, boolean, AudioMode | undefined]>([
    ['ask', false, 'text'],
    ['audio', false, undefined],
    ['text', false, undefined],
    ['ask', true, 'audio'],
    ['audio', true, undefined],
    ['text', true, 'audio'],
  ])('audio-or-text choice %s with a model that hears and speaks = %s becomes %s', (audioMode, hearsAndSpeaks, whileOn) => {
    const override = overrideOf({ audioMode }, { modelHearsAndSpeaks: hearsAndSpeaks })
    expect(override && { yours: override.yours, whileOn: override.whileOn }).toEqual(
      whileOn === undefined ? undefined : { yours: audioMode, whileOn },
    )
  })

  it('forces stopping on silence on, and leaves it alone when it is already on', () => {
    expect(overrideOf({ autoStop: false }, plain, 'autoStop')).toEqual({ setting: 'autoStop', yours: false, whileOn: true })
    expect(overrideOf({ autoStop: true }, plain, 'autoStop')).toBeUndefined()
  })

  it('forces sending at once on, and leaves it alone when it is already on', () => {
    expect(overrideOf({ autoSend: false }, plain, 'autoSend')).toEqual({ setting: 'autoSend', yours: false, whileOn: true })
    expect(overrideOf({ autoSend: true }, plain, 'autoSend')).toBeUndefined()
  })

  it.each<[ReadAloud, boolean]>([
    ['off', true],
    ['voice', true],
    ['always', false],
  ])('reads every reply aloud: %s is overridden = %s', (readAloud, overridden) => {
    const override = overrideOf({ readAloud }, plain, 'readAloud')
    expect(override).toEqual(overridden ? { setting: 'readAloud', yours: readAloud, whileOn: 'always' } : undefined)
  })

  it('lists the overrides in the order the settings appear', () => {
    const all = handsFreeOverrides({ audioMode: 'ask', autoStop: false, autoSend: false, readAloud: 'off' }, speaking)
    expect(all.map((o) => o.setting)).toEqual(['audioMode', 'autoStop', 'autoSend', 'readAloud'])
  })
})
