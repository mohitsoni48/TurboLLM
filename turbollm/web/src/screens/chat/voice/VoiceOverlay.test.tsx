import { act, fireEvent, render, screen } from '@testing-library/react'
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

  it.each([['generating', 'thinking'], ['speaking', 'speaking'], ['ducked', 'hearing'], ['confirming', 'hearing']] as const)(
    'offers Stop while a reply runs (%s), streaming, read, or held while the user is heard', (phase, label) => {
      const h = handlers()
      render(<VoiceOverlay {...h} level={level} envelope={envelope} />)
      showPhase(phase, label)
      fireEvent.click(screen.getByRole('button', { name: /^stop/i }))
      expect(h.onStopReply).toHaveBeenCalledTimes(1)
    },
  )

  it('when paused, says why and offers Resume, not Stop', () => {
    const h = handlers()
    render(<VoiceOverlay {...h} level={level} envelope={envelope} />)
    showPhase('idle', 'paused', 'The microphone could not be opened.')
    expect(screen.getAllByText('The microphone could not be opened.').length).toBeGreaterThan(0)
    expect(button(/^stop/i)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /resume/i }))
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
    fireEvent.click(screen.getByRole('button', { name: /end conversation/i }))
    expect(h.onEnd).toHaveBeenCalledTimes(1)
  })

  it('has no status region of its own: the chat screen keeps one across overlay and pill (B-6)', () => {
    render(<VoiceOverlay {...handlers()} level={level} envelope={envelope} />)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it.each([
    ['Stop', 'speaking', 'speaking'],
    ['Resume', 'idle', 'paused'],
  ] as const)('focuses Collapse when the focused %s button disappears', async (name, phase, label) => {
    const user = userEvent.setup()
    render(<VoiceOverlay {...handlers()} level={level} envelope={envelope} />)
    showPhase(phase, label)
    await user.tab()
    await user.tab()
    const control = screen.getByRole('button', { name })
    expect(control).toHaveFocus()
    showPhase('listening', 'listening')
    expect(control).not.toBeInTheDocument()
    expect(button(/collapse/i)).toHaveFocus()
  })

  it('keeps focus on Stop while the reply moves from generating to speaking', () => {
    render(<VoiceOverlay {...handlers()} level={level} envelope={envelope} />)
    showPhase('generating', 'thinking')
    const stop = screen.getByRole('button', { name: /^stop/i })
    stop.focus()
    showPhase('speaking', 'speaking')
    expect(stop).toHaveFocus()
  })

  it('does not pull focus away from the composer when a reply ends', () => {
    render(
      <>
        <VoiceOverlay {...handlers()} level={level} envelope={envelope} />
        <textarea aria-label="Message" />
      </>,
    )
    showPhase('speaking', 'speaking')
    const composer = screen.getByRole('textbox')
    composer.focus()
    showPhase('listening', 'listening')
    expect(composer).toHaveFocus()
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

describe('collapsing to the pill', () => {
  it('Collapse and Expand only tell the screen: they save nothing themselves', () => {
    const h = handlers()
    const onExpand = vi.fn()
    const { rerender } = render(<VoiceOverlay {...h} level={level} envelope={envelope} />)
    fireEvent.click(screen.getByRole('button', { name: /collapse/i }))
    rerender(<VoicePill onExpand={onExpand} onEnd={h.onEnd} level={level} envelope={envelope} />)
    fireEvent.click(screen.getByRole('button', { name: /expand/i }))
    expect(useVoiceStore.getState().overlayCollapsed).toBe(false)
    expect(localStorage.getItem('tllm.voice.overlayCollapsed')).toBeNull()
  })

  it('tells the screen it was collapsed or expanded by hand', () => {
    const h = handlers()
    const onExpand = vi.fn()
    const { rerender } = render(<VoiceOverlay {...h} level={level} envelope={envelope} />)
    fireEvent.click(screen.getByRole('button', { name: /collapse/i }))
    expect(h.onCollapse).toHaveBeenCalledTimes(1)
    rerender(<VoicePill onExpand={onExpand} onEnd={h.onEnd} level={level} envelope={envelope} />)
    fireEvent.click(screen.getByRole('button', { name: /expand/i }))
    expect(onExpand).toHaveBeenCalledTimes(1)
  })
})

// Review P4 Q-10: the state dot takes its colour from the same role as the orb.
describe('the state dot', () => {
  it.each([
    ['listening', 'var(--info)'], ['speaking', 'var(--accent)'], ['thinking', 'var(--voice-working)'],
    ['tool', 'var(--voice-working)'], ['interrupted', 'var(--faint)'], ['paused', 'var(--faint)'],
  ] as const)('for %s is %s', (label, colour) => {
    render(<VoiceOverlay {...handlers()} level={level} envelope={envelope} />)
    act(() => voiceView.patch({ label }))
    const dot = screen.getByTestId('voice-state').querySelector('[aria-hidden]') as HTMLElement
    expect(dot.style.background).toBe(colour)
  })
})
