import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LiveToolCall, Message } from '../../../lib/chat-types'
import type { SpeechProgress } from '../../../lib/voice/tts'
import { VOICE_VIEW_OFF, voiceView } from '../../../lib/voice/voice-view'
import { useVoiceStore } from '../../../stores/voice'
import { loudness } from '../../../lib/voice/loudness'
import { waitingCards } from '../../../lib/waiting-cards'
import { useAnswerStepAside, useVoiceSurface, type AnswerStepAsideInput } from './useVoiceSurface'

const progress = vi.hoisted(() => {
  const listeners = new Set<(p: SpeechProgress) => void>()
  return {
    listeners,
    onProgress: (l: (p: SpeechProgress) => void) => { listeners.add(l); return () => { listeners.delete(l) } },
    emit: (p: SpeechProgress) => { for (const l of [...listeners]) l(p) },
  }
})
vi.mock('../../../lib/voice/tts', () => ({ speaker: { onProgress: progress.onProgress } }))

const routineConfirm = (): LiveToolCall => ({ id: 't1', name: 'create_routine', args: {}, status: 'done', result: 'Created routine "r1"' })
const savedReply = (id: string, toolCalls: Message['toolCalls'] = []): AnswerStepAsideInput['lastSaved'] => ({ id, role: 'assistant', toolCalls })

/** The two hooks the way the chat screen uses them: the step-aside first (the conversation hook needs it), then the
 *  surface. */
type SurfaceProps = AnswerStepAsideInput & { active: boolean; voiceLevel: () => number | null }

function surface(initial: Partial<SurfaceProps> = {}) {
  const input: SurfaceProps = { active: true, live: null, lastSaved: undefined, voiceLevel: () => null, ...initial }
  const hook = renderHook((p: SurfaceProps) => {
    const stepAside = useAnswerStepAside(p)
    return { ...useVoiceSurface({ active: p.active, voiceLevel: p.voiceLevel, ...stepAside }), ...stepAside }
  }, { initialProps: input })
  const update = (change: Partial<SurfaceProps>) => { Object.assign(input, change); hook.rerender({ ...input }) }
  return { ...hook, update }
}

beforeEach(() => {
  useVoiceStore.setState({ overlayCollapsed: false })
  progress.listeners.clear()
})
afterEach(() => { act(() => voiceView.patch(VOICE_VIEW_OFF)) })

describe('useVoiceSurface', () => {
  it('shows nothing while the conversation is off', () => {
    expect(surface({ active: false }).result.current.shown).toBeNull()
  })

  it('shows the overlay, or the pill once the user collapsed it', () => {
    const s = surface()
    expect(s.result.current.shown).toBe('overlay')
    act(() => useVoiceStore.setState({ overlayCollapsed: true }))
    expect(s.result.current.shown).toBe('pill')
  })

  it('steps aside to the pill for a reply waiting on the user, and says it is needed, without saving that', () => {
    const s = surface({ lastSaved: savedReply('m2', [{ id: 't1', name: 'create_routine', args: {}, result: 'Created routine "r1"' }]) })
    expect(s.result.current.shown).toBe('pill')
    expect(s.result.current.answerNeeded).toBe(true)
    expect(useVoiceStore.getState().overlayCollapsed).toBe(false)
  })

  it('writes no notice itself: the conversation is the one writer of the notice (B-4)', () => {
    surface({ lastSaved: savedReply('m2', [{ id: 't1', name: 'create_routine', args: {}, result: 'Created routine "r1"' }]) })
    expect(voiceView.get().notice).toBeNull()
  })

  it('the user can expand it by hand for that reply; the next reply follows the saved choice', () => {
    const s = surface({ live: { assistantId: 'a1', timeline: [{ kind: 'tool', call: routineConfirm() }] } })
    expect(s.result.current.shown).toBe('pill')
    act(() => s.result.current.expandedByHand())
    expect(s.result.current.shown).toBe('overlay')
    expect(s.result.current.answerNeeded).toBe(false)
    s.update({ live: { assistantId: 'a2', timeline: [{ kind: 'tool', call: routineConfirm() }] } })
    expect(s.result.current.shown).toBe('pill')
    s.update({ live: { assistantId: 'a3', timeline: [] } })
    expect(s.result.current.shown).toBe('overlay')
  })

  it('feeds the speaking envelope from the speaker while the conversation is on, and not after', () => {
    const s = surface()
    act(() => progress.emit({ readingId: 'r', kind: 'reply', state: 'start' }))
    act(() => progress.emit({ readingId: 'r', kind: 'reply', word: 'Hello', at: 0, piece: 'Hello.', rate: 1, estimated: false }))
    expect(s.result.current.envelope.sample(performance.now() + 30)).toBeGreaterThan(0)
    s.update({ active: false })
    expect(progress.listeners.size).toBe(0)
  })
})

// Review P4 Q-8: the surface hook is where the collapse choice is written, in one place.
describe('useVoiceSurface: collapse and expand', () => {
  it('collapse saves the choice and shows the pill; expand saves the other choice', () => {
    const s = surface()
    act(() => s.result.current.collapse())
    expect(useVoiceStore.getState().overlayCollapsed).toBe(true)
    expect(localStorage.getItem('tllm.voice.overlayCollapsed')).toBe('true')
    expect(s.result.current.shown).toBe('pill')
    act(() => s.result.current.expand())
    expect(useVoiceStore.getState().overlayCollapsed).toBe(false)
    expect(s.result.current.shown).toBe('overlay')
  })

  it('expand over a reply waiting on the user brings the overlay back for that reply', () => {
    const s = surface({ live: { assistantId: 'a1', timeline: [{ kind: 'tool', call: routineConfirm() }] } })
    expect(s.result.current.shown).toBe('pill')
    act(() => s.result.current.expand())
    expect(s.result.current.shown).toBe('overlay')
  })
})

// X-5: a spoken reply's rings follow its real voice (the stream player's level); the browser speaker keeps the
// envelope it builds from words.
describe('useVoiceSurface: the rings follow a real voice', () => {
  it('follows the own level of the reply voice while it has one', () => {
    let level: number | null = 0.25
    const s = surface({ voiceLevel: () => level })
    expect(s.result.current.envelope.sample(performance.now())).toBeCloseTo(loudness(0.25), 5)
    level = 0.04
    expect(s.result.current.envelope.sample(performance.now())).toBeCloseTo(loudness(0.04), 5)
  })

  it('keeps the envelope built from words while the voice has no level (the browser speaker)', () => {
    const s = surface({ voiceLevel: () => null })
    act(() => progress.emit({ readingId: 'r', kind: 'reply', state: 'start' }))
    act(() => progress.emit({ readingId: 'r', kind: 'reply', word: 'Hello', at: 0, piece: 'Hello.', rate: 1, estimated: false }))
    expect(s.result.current.envelope.sample(performance.now() + 30)).toBeGreaterThan(0.9)
  })
})

// X-4: the step-aside (and its notice) ends the moment the user answers the card, not at the next turn.
describe('useAnswerStepAside: a card the user answered', () => {
  it('stops asking the moment the routine card says it no longer waits', () => {
    const s = surface({ lastSaved: savedReply('m2', [{ id: 't1', name: 'create_routine', args: {}, result: 'Created routine "r1"' }]) })
    let withdraw: () => void = () => {}
    act(() => { withdraw = waitingCards.report('create:r1', true) })
    expect(s.result.current.answerNeeded).toBe(true)
    act(() => { withdraw(); withdraw = waitingCards.report('create:r1', false) })
    expect(s.result.current.answerNeeded).toBe(false)
    expect(s.result.current.shown).toBe('overlay')
    act(() => withdraw())
  })
})
