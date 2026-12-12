import { describe, it, expect } from 'vitest'
import type { AudioMode, ReadAloud } from '../../stores/voice'
import { handsFreeOverrides, type ConversationContext, type HandsFreeOverride, type VoiceChoices } from './hands-free-overrides'

const matching: VoiceChoices = { audioMode: 'text', autoStop: true, autoSend: true, readAloud: 'always' }
const transcribing: ConversationContext = { modelHears: false, modelHearsAndSpeaks: false, sttAvailable: true }
const hearsWithStt: ConversationContext = { modelHears: true, modelHearsAndSpeaks: false, sttAvailable: true }
const hearsWithoutStt: ConversationContext = { modelHears: true, modelHearsAndSpeaks: false, sttAvailable: false }
const hearsAndSpeaks: ConversationContext = { modelHears: true, modelHearsAndSpeaks: true, sttAvailable: true }

function overrideOf(choices: Partial<VoiceChoices>, ctx: ConversationContext, setting: HandsFreeOverride['setting']) {
  return handsFreeOverrides({ ...matching, ...choices }, ctx).find((o) => o.setting === setting)
}

describe('handsFreeOverrides', () => {
  it('returns nothing when every choice already matches what a conversation does', () => {
    expect(handsFreeOverrides(matching, transcribing)).toEqual([])
  })

  describe('the audio-or-text choice follows the route a recording takes', () => {
    it.each<[string, AudioMode, AudioMode, ConversationContext]>([
      ['a model that hears, with speech-to-text', 'ask', 'text', hearsWithStt],
      ['a model that does not hear', 'ask', 'text', transcribing],
      ['a model that hears and speaks', 'ask', 'audio', hearsAndSpeaks],
      ['a model that hears and speaks', 'text', 'audio', hearsAndSpeaks],
      ['a model that hears, with no speech-to-text', 'ask', 'audio', hearsWithoutStt],
      ['a model that hears, with no speech-to-text', 'text', 'audio', hearsWithoutStt],
    ])('with %s, %s is overridden to %s', (_case, audioMode, whileOn, ctx) => {
      expect(overrideOf({ audioMode }, ctx, 'audioMode')).toEqual({ setting: 'audioMode', yours: audioMode, whileOn })
    })

    it.each<[string, AudioMode, ConversationContext]>([
      ['a model that hears, with speech-to-text', 'audio', hearsWithStt],
      ['a model that hears, with speech-to-text', 'text', hearsWithStt],
      ['a model that does not hear', 'audio', transcribing],
      ['a model that does not hear', 'text', transcribing],
      ['a model that hears and speaks', 'audio', hearsAndSpeaks],
      ['a model that hears, with no speech-to-text', 'audio', hearsWithoutStt],
    ])('with %s, %s is left alone', (_case, audioMode, ctx) => {
      expect(overrideOf({ audioMode }, ctx, 'audioMode')).toBeUndefined()
    })
  })

  it('forces stopping on silence on, and leaves it alone when it is already on', () => {
    expect(overrideOf({ autoStop: false }, transcribing, 'autoStop')).toEqual({ setting: 'autoStop', yours: false, whileOn: true })
    expect(overrideOf({ autoStop: true }, transcribing, 'autoStop')).toBeUndefined()
  })

  it('forces sending at once on, and leaves it alone when it is already on', () => {
    expect(overrideOf({ autoSend: false }, transcribing, 'autoSend')).toEqual({ setting: 'autoSend', yours: false, whileOn: true })
    expect(overrideOf({ autoSend: true }, transcribing, 'autoSend')).toBeUndefined()
  })

  it.each<[ReadAloud]>([['off'], ['voice']])('reads every reply aloud: %s is overridden to always', (readAloud) => {
    expect(overrideOf({ readAloud }, transcribing, 'readAloud')).toEqual({ setting: 'readAloud', yours: readAloud, whileOn: 'always' })
  })

  it('leaves reading every reply aloud alone', () => {
    expect(overrideOf({ readAloud: 'always' }, transcribing, 'readAloud')).toBeUndefined()
  })

  it('lists the overrides in the order the settings appear', () => {
    const all = handsFreeOverrides({ audioMode: 'ask', autoStop: false, autoSend: false, readAloud: 'off' }, hearsAndSpeaks)
    expect(all.map((o) => o.setting)).toEqual(['audioMode', 'autoStop', 'autoSend', 'readAloud'])
  })
})
