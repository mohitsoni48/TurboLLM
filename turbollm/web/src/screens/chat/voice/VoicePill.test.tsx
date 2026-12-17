import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConversationPhase } from '../../../lib/voice/conversation-mode'
import { TtsEnvelope } from '../../../lib/voice/tts-envelope'
import { VOICE_VIEW_OFF, voiceView, type VoiceLabel } from '../../../lib/voice/voice-view'
import { quietOrb } from './voice-test-support'
import { VoicePill } from './VoicePill'

const envelope = new TtsEnvelope(() => 0)
const level = () => null
const button = (name: RegExp) => screen.queryByRole('button', { name })

function showPhase(phase: ConversationPhase, label: VoiceLabel, notice: string | null = null) {
  act(() => voiceView.patch({ phase, label, notice }))
}

beforeEach(() => quietOrb())
afterEach(() => {
  act(() => voiceView.patch(VOICE_VIEW_OFF))
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('VoicePill', () => {
  it('shows the small orb, the state word, Expand and End', () => {
    const onEnd = vi.fn()
    render(<VoicePill onExpand={vi.fn()} onEnd={onEnd} level={level} envelope={envelope} />)
    showPhase('capturing', 'hearing')
    expect(screen.getByTestId('voice-pill')).toHaveTextContent('Hearing you')
    expect(screen.getByTestId('voice-pill').querySelector('canvas')).not.toBeNull()
    button(/end conversation/i)?.click()
    expect(onEnd).toHaveBeenCalledTimes(1)
  })

  it('has no status region of its own: the chat screen keeps one across overlay and pill (B-6)', () => {
    render(<VoicePill onExpand={vi.fn()} onEnd={vi.fn()} level={level} envelope={envelope} />)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('shows the notice', () => {
    render(<VoicePill onExpand={vi.fn()} onEnd={vi.fn()} level={level} envelope={envelope} />)
    showPhase('speaking', 'speaking', 'Your answer is needed below.')
    expect(screen.getByTestId('voice-pill')).toHaveTextContent('Your answer is needed below.')
  })
})
