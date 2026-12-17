import { describe, expect, it, vi } from 'vitest'
import type { ConversationPhase } from './conversation-mode'
import { createVoiceView, labelRole, VOICE_VIEW_OFF, voiceLabel, voiceLabelText, voiceView, type VoiceLabel } from './voice-view'

const NONE = { toolPending: false, speaking: false }

describe('voiceLabel', () => {
  const table: [ConversationPhase, { toolPending: boolean; speaking: boolean }, VoiceLabel][] = [
    ['idle', NONE, 'paused'],
    ['listening', NONE, 'listening'],
    ['capturing', NONE, 'hearing'],
    ['transcribing', NONE, 'thinking'],
    ['generating', NONE, 'thinking'],
    ['generating', { toolPending: false, speaking: true }, 'speaking'],
    ['generating', { toolPending: true, speaking: false }, 'tool'],
    ['generating', { toolPending: true, speaking: true }, 'tool'],
    ['speaking', NONE, 'speaking'],
    ['speaking', { toolPending: false, speaking: true }, 'speaking'],
    ['ducked', NONE, 'paused-listening'],
    ['ducked', { toolPending: true, speaking: true }, 'paused-listening'],
    ['confirming', NONE, 'paused-listening'],
    ['confirming', { toolPending: true, speaking: false }, 'paused-listening'],
  ]
  it.each(table)('%s with %o shows %s', (phase, flags, label) => {
    expect(voiceLabel(phase, flags)).toBe(label)
  })
})

describe('voiceLabelText', () => {
  it('says each state in words', () => {
    const labels: VoiceLabel[] = ['listening', 'hearing', 'thinking', 'tool', 'speaking', 'paused-listening', 'paused', 'interrupted']
    expect(labels.map(voiceLabelText))
      .toEqual(['Listening', 'Hearing you', 'Thinking', 'Using a tool', 'Speaking', 'Paused, listening', 'Paused', 'Interrupted'])
  })
})

describe('the voice view store', () => {
  it('starts as the view of a conversation that is off', () => {
    expect(createVoiceView().get()).toEqual(VOICE_VIEW_OFF)
    expect(VOICE_VIEW_OFF).toEqual({ phase: 'idle', label: 'paused', userCaption: '', assistantCaption: null, notice: null })
  })

  it('tells its listeners once per patch that changes something', () => {
    const view = createVoiceView()
    const listener = vi.fn()
    view.subscribe(listener)
    view.patch({ phase: 'listening', label: 'listening' })
    expect(listener).toHaveBeenCalledTimes(1)
    expect(view.get()).toMatchObject({ phase: 'listening', label: 'listening' })
  })

  it('tells nobody about a patch that changes nothing', () => {
    const view = createVoiceView()
    view.patch({ userCaption: 'hello', assistantCaption: { text: 'Hi there.', spokenTo: 2 } })
    const listener = vi.fn()
    view.subscribe(listener)
    view.patch({ userCaption: 'hello' })
    view.patch({ assistantCaption: { text: 'Hi there.', spokenTo: 2 } })
    view.patch({})
    expect(listener).not.toHaveBeenCalled()
  })

  it('tells listeners when the spoken part of the caption moves on', () => {
    const view = createVoiceView()
    view.patch({ assistantCaption: { text: 'Hi there.', spokenTo: 2 } })
    const listener = vi.fn()
    view.subscribe(listener)
    view.patch({ assistantCaption: { text: 'Hi there.', spokenTo: 8 } })
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('returns the same object between patches (for useSyncExternalStore), a new one after', () => {
    const view = createVoiceView()
    const first = view.get()
    expect(view.get()).toBe(first)
    view.patch({ notice: 'x' })
    expect(view.get()).not.toBe(first)
    const second = view.get()
    view.patch({ notice: 'x' })
    expect(view.get()).toBe(second)
  })

  it('stops telling a listener once it unsubscribes', () => {
    const view = createVoiceView()
    const listener = vi.fn()
    view.subscribe(listener)()
    view.patch({ notice: 'y' })
    expect(listener).not.toHaveBeenCalled()
  })

  it('is one store for the page', () => {
    expect(voiceView.get()).toEqual(VOICE_VIEW_OFF)
  })
})

// Review P4 Q-10: whose turn each state word is, one answer for the orb and the state dot.
describe('labelRole', () => {
  it.each([
    ['listening', 'you'], ['hearing', 'you'], ['paused-listening', 'you'], ['speaking', 'assistant'], ['thinking', 'working'], ['tool', 'working'],
    ['interrupted', 'rest'], ['paused', 'rest'],
  ] as const)('%s is %s', (label, role) => { expect(labelRole(label)).toBe(role) })
})
