import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConversationPhase } from '../../../lib/voice/conversation-mode'
import { TtsEnvelope } from '../../../lib/voice/tts-envelope'
import { VOICE_VIEW_OFF, voiceView, type VoiceLabel } from '../../../lib/voice/voice-view'
import { useVoiceStore } from '../../../stores/voice'
import { quietOrb } from './voice-test-support'
import { VoiceOverlay } from './VoiceOverlay'
import { VoicePill } from './VoicePill'

const handlers = () => ({ onCollapse: vi.fn(), onStopReply: vi.fn(), onEnd: vi.fn(), onResume: vi.fn() })
const envelope = new TtsEnvelope(() => 0)
const level = () => null

function showPhase(phase: ConversationPhase, label: VoiceLabel, notice: string | null = null) {
  act(() => voiceView.patch({ phase, label, notice }))
}

beforeEach(() => {
  quietOrb()
  useVoiceStore.setState({ overlayCollapsed: false })
})
afterEach(() => {
  act(() => voiceView.patch(VOICE_VIEW_OFF))
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
})

const button = (name: RegExp) => screen.queryByRole('button', { name })

describe('VoiceOverlay', () => {
  it('while listening offers Collapse and End conversation, not Stop or Resume', () => {
    render(<VoiceOverlay {...handlers()} level={level} envelope={envelope} />)
    showPhase('listening', 'listening')
    expect(button(/collapse/i)).not.toBeNull()
    expect(button(/end conversation/i)).not.toBeNull()
    expect(button(/^stop/i)).toBeNull()
    expect(button(/resume/i)).toBeNull()
  })

  it.each([['generating', 'thinking'], ['speaking', 'speaking']] as const)(
    'offers Stop while a reply runs (%s), streaming or still being read', (phase, label) => {
      const h = handlers()
      render(<VoiceOverlay {...h} level={level} envelope={envelope} />)
      showPhase(phase, label)
      button(/^stop/i)?.click()
      expect(h.onStopReply).toHaveBeenCalledTimes(1)
    },
  )

  it('when paused, says why and offers Resume, not Stop', () => {
    const h = handlers()
    render(<VoiceOverlay {...h} level={level} envelope={envelope} />)
    showPhase('idle', 'paused', 'The microphone could not be opened.')
    expect(screen.getAllByText('The microphone could not be opened.').length).toBeGreaterThan(0)
    expect(button(/^stop/i)).toBeNull()
    button(/resume/i)?.click()
    expect(h.onResume).toHaveBeenCalledTimes(1)
  })

  it('shows the state word and the captions', () => {
    render(<VoiceOverlay {...handlers()} level={level} envelope={envelope} />)
    act(() => voiceView.patch({ phase: 'speaking', label: 'speaking', userCaption: 'Tell me a joke', assistantCaption: { text: 'Why not.', spokenTo: 3 } }))
    expect(screen.getByTestId('voice-state')).toHaveTextContent('Speaking')
    expect(screen.getByText('Tell me a joke')).toBeInTheDocument()
    expect(screen.getByTestId('caption-spoken')).toHaveTextContent('Why')
  })

  it('End conversation ends it', () => {
    const h = handlers()
    render(<VoiceOverlay {...h} level={level} envelope={envelope} />)
    showPhase('listening', 'listening')
    button(/end conversation/i)?.click()
    expect(h.onEnd).toHaveBeenCalledTimes(1)
  })

  it('has a status region for screen readers', () => {
    render(<VoiceOverlay {...handlers()} level={level} envelope={envelope} />)
    expect(screen.getByRole('status')).toBeInTheDocument()
  })

  it('every control is a button reachable by Tab, with a name', async () => {
    const user = userEvent.setup()
    render(<VoiceOverlay {...handlers()} level={level} envelope={envelope} />)
    showPhase('speaking', 'speaking')
    const names: string[] = []
    for (let i = 0; i < 3; i++) {
      await user.tab()
      names.push(document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '')
    }
    expect(names.join('|')).toMatch(/collapse/i)
    expect(names.join('|')).toMatch(/stop/i)
    expect(names.join('|')).toMatch(/end conversation/i)
  })
})

/** The two the way the chat screen shows them: the pill while collapsed, the overlay otherwise. */
function Shown() {
  const collapsed = useVoiceStore((s) => s.overlayCollapsed)
  const h = handlers()
  return collapsed
    ? <VoicePill onExpand={vi.fn()} onEnd={h.onEnd} level={level} envelope={envelope} />
    : <VoiceOverlay {...h} level={level} envelope={envelope} />
}

describe('collapsing to the pill', () => {
  it('Collapse saves the choice and the pill takes the overlay\'s place; Expand undoes both', () => {
    render(<Shown />)
    showPhase('listening', 'listening')
    act(() => button(/collapse/i)?.click())
    expect(useVoiceStore.getState().overlayCollapsed).toBe(true)
    expect(localStorage.getItem('tllm.voice.overlayCollapsed')).toBe('true')
    expect(screen.getByTestId('voice-pill')).toBeInTheDocument()
    expect(button(/collapse/i)).toBeNull()
    act(() => button(/expand/i)?.click())
    expect(useVoiceStore.getState().overlayCollapsed).toBe(false)
    expect(screen.queryByTestId('voice-pill')).toBeNull()
  })

  it('tells the screen it was collapsed or expanded by hand', () => {
    const h = handlers()
    const onExpand = vi.fn()
    const { rerender } = render(<VoiceOverlay {...h} level={level} envelope={envelope} />)
    button(/collapse/i)?.click()
    expect(h.onCollapse).toHaveBeenCalledTimes(1)
    rerender(<VoicePill onExpand={onExpand} onEnd={h.onEnd} level={level} envelope={envelope} />)
    button(/expand/i)?.click()
    expect(onExpand).toHaveBeenCalledTimes(1)
  })
})
