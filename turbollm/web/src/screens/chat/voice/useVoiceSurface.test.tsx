import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LiveToolCall, Message } from '../../../lib/chat-types'
import type { SpeechProgress } from '../../../lib/voice/tts'
import { VOICE_VIEW_OFF, voiceView } from '../../../lib/voice/voice-view'
import { useVoiceStore } from '../../../stores/voice'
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
function surface(initial: Partial<AnswerStepAsideInput & { active: boolean }> = {}) {
  const input = { active: true, live: null, lastSaved: undefined, ...initial } as AnswerStepAsideInput & { active: boolean }
  const hook = renderHook((p: AnswerStepAsideInput & { active: boolean }) => {
    const stepAside = useAnswerStepAside(p)
    return { ...useVoiceSurface({ active: p.active, ...stepAside }), ...stepAside }
  }, { initialProps: input })
  const update = (change: Partial<AnswerStepAsideInput & { active: boolean }>) => { Object.assign(input, change); hook.rerender({ ...input }) }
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
    act(() => progress.emit({ readingId: 'r', state: 'start' }))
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
