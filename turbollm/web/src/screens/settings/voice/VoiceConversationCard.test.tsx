import { afterEach, describe, it, expect, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useVoiceStore } from '../../../stores/voice'
import { VoiceConversationCard } from './VoiceConversationCard'

const renderCard = () => render(<VoiceConversationCard />)

beforeEach(() => {
  useVoiceStore.setState({
    audioMode: 'ask', autoStop: false, autoSend: false, readAloud: 'off', conversation: false, bargeIn: true, echoProfile: 'speakers',
  })
})

describe('VoiceConversationCard switch', () => {
  it('is labelled Beta, off by default, and toggles the conversation key', async () => {
    renderCard()
    expect(screen.getByText('Beta')).toBeTruthy()
    const toggle = screen.getByRole('checkbox', { name: /Hands-free conversation/ }) as HTMLInputElement
    expect(toggle.checked).toBe(false)
    await userEvent.click(toggle)
    expect(useVoiceStore.getState().conversation).toBe(true)
    expect(localStorage.getItem('tllm.voice.conversation')).toBe('true')
    await userEvent.click(toggle)
    expect(useVoiceStore.getState().conversation).toBe(false)
  })
})

describe('VoiceConversationCard barge-in rows', () => {
  const HEADPHONES_HINT = 'Use headphones to interrupt by speaking'
  const bargeInToggle = () => screen.getByRole('checkbox', { name: /Interrupt by speaking/ }) as HTMLInputElement
  const output = (name: 'Speakers' | 'Headphones') => screen.getByRole('radio', { name }) as HTMLInputElement
  const asAndroidApp = () => {
    ;(globalThis as { TurboLLMNative?: unknown }).TurboLLMNative = { postMessage: () => {}, addEventListener: () => {} }
  }

  afterEach(() => {
    delete (globalThis as { TurboLLMNative?: unknown }).TurboLLMNative
  })

  it('lets the user interrupt by speaking, tuned for speakers, by default', () => {
    renderCard()
    expect(bargeInToggle().checked).toBe(true)
    expect(output('Speakers').checked).toBe(true)
    expect(output('Headphones').checked).toBe(false)
  })

  it('asks what the replies come out of as one group named "I\'m using"', () => {
    renderCard()
    expect(screen.getByRole('radiogroup', { name: 'I’m using' })).toBeTruthy()
  })

  it('saves turning interrupting by speaking off and on', async () => {
    renderCard()
    await userEvent.click(bargeInToggle())
    expect(useVoiceStore.getState().bargeIn).toBe(false)
    expect(localStorage.getItem('tllm.voice.bargeIn')).toBe('false')
    await userEvent.click(bargeInToggle())
    expect(localStorage.getItem('tllm.voice.bargeIn')).toBe('true')
  })

  it('saves speakers or headphones', async () => {
    renderCard()
    await userEvent.click(output('Headphones'))
    expect(useVoiceStore.getState().echoProfile).toBe('headphones')
    expect(localStorage.getItem('tllm.voice.echoProfile')).toBe('headphones')
    await userEvent.click(output('Speakers'))
    expect(localStorage.getItem('tllm.voice.echoProfile')).toBe('speakers')
  })

  it('tells the user to use headphones where speakers cannot be interrupted by voice', () => {
    asAndroidApp()
    renderCard()
    expect(screen.getByText(HEADPHONES_HINT)).toBeTruthy()
  })

  it('drops the hint once headphones are picked', () => {
    asAndroidApp()
    useVoiceStore.setState({ echoProfile: 'headphones' })
    renderCard()
    expect(screen.queryByText(HEADPHONES_HINT)).toBeNull()
  })

  it('gives no hint in a browser that can be interrupted on speakers', () => {
    renderCard()
    expect(screen.queryByText(HEADPHONES_HINT)).toBeNull()
  })
})

describe('VoiceConversationCard holds only the conversation', () => {
  it('has no list of the settings a conversation overrides, even when it would override some', () => {
    renderCard()
    expect(screen.queryByText('While a conversation is on')).toBeNull()
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('says nothing about speech-to-text or read-aloud readiness: Speech recognition and Read aloud do', () => {
    renderCard()
    expect(screen.queryByText(/Speech-to-text/)).toBeNull()
    expect(screen.queryByText(/read the replies/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Set it up' })).toBeNull()
  })
})
