import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useVoiceStore } from '../../../stores/voice'
import { ReadAloudCard } from './ReadAloudCard'

const tts = { available: true, voices: [] as { id: string; name: string; lang: string; local: boolean }[], speaking: null as string | null }
const speaker = { speak: vi.fn(), stop: vi.fn() }
const installer = { fn: null as (() => void) | null }

vi.mock('../../../lib/voice/use-tts', () => ({
  useTtsAvailable: () => tts.available,
  useAllTtsVoices: () => tts.voices,
  useSpeakingId: () => tts.speaking,
  readAloudOptions: () => {
    const { ttsVoice, ttsRate, onlineVoices } = useVoiceStore.getState()
    return { voiceId: ttsVoice, rate: ttsRate, allowOnline: onlineVoices }
  },
}))
vi.mock('../../../lib/voice/tts', () => ({
  speaker: { speak: (...a: unknown[]) => speaker.speak(...a), stop: () => speaker.stop() },
  ttsVoiceInstaller: () => installer.fn,
}))

beforeEach(() => {
  vi.clearAllMocks()
  tts.available = true
  tts.voices = []
  tts.speaking = null
  installer.fn = null
  useVoiceStore.setState({ readAloud: 'off', ttsVoice: '', ttsRate: 1, onlineVoices: false })
})

describe('ReadAloudCard', () => {
  it('is titled Read aloud', () => {
    render(<ReadAloudCard />)
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Read aloud')
  })

  it('explains and disables the controls when the device has no voice', () => {
    tts.available = false
    render(<ReadAloudCard />)
    expect(screen.getByText(/no speech voice the browser can use/)).toBeTruthy()
    for (const name of ['Read replies aloud', 'Voice', 'Speed']) {
      expect((screen.getByLabelText(name) as HTMLInputElement).disabled).toBe(true)
    }
    expect((screen.getByRole('button', { name: 'Play a sample' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('stores the chosen voice', async () => {
    tts.voices = [{ id: 'v1', name: 'Anna', lang: 'de-DE', local: true }, { id: 'v2', name: 'Bob', lang: 'en-US', local: true }]
    render(<ReadAloudCard />)
    const select = screen.getByRole('combobox', { name: 'Voice' }) as HTMLSelectElement
    expect(within(select).getByText('Anna (de-DE)')).toBeTruthy()
    await userEvent.selectOptions(select, 'v2')
    expect(useVoiceStore.getState().ttsVoice).toBe('v2')
  })

  it('stores the speed', () => {
    render(<ReadAloudCard />)
    expect(screen.getByText('1.0×')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Speed'), { target: { value: '1.5' } })
    expect(useVoiceStore.getState().ttsRate).toBe(1.5)
  })

  it('keeps the read-aloud choice\'s three options and key under its new label', async () => {
    render(<ReadAloudCard />)
    const select = screen.getByRole('combobox', { name: 'Read replies aloud' }) as HTMLSelectElement
    expect([...select.options].map((o) => o.value)).toEqual(['off', 'voice', 'always'])
    await userEvent.selectOptions(select, 'always')
    expect(useVoiceStore.getState().readAloud).toBe('always')
    expect(localStorage.getItem('tllm.voice.readAloud')).toBe('always')
  })

  it('plays a sample with the chosen voice and rate through the speaker, and stops it', async () => {
    useVoiceStore.setState({ ttsVoice: 'v1', ttsRate: 1.2 })
    tts.voices = [{ id: 'v1', name: 'Anna', lang: 'de-DE', local: true }]
    const { rerender } = render(<ReadAloudCard />)
    await userEvent.click(screen.getByRole('button', { name: 'Play a sample' }))
    expect(speaker.speak).toHaveBeenCalledWith('voice-sample', 'So klingen die Antworten.', { voiceId: 'v1', rate: 1.2, allowOnline: false, language: 'de' })
    tts.speaking = 'voice-sample'
    rerender(<ReadAloudCard />)
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(speaker.stop).toHaveBeenCalledTimes(1)
  })

  it('offers Get voices where the app can open voice downloads', async () => {
    installer.fn = vi.fn()
    render(<ReadAloudCard />)
    await userEvent.click(screen.getByRole('button', { name: 'Get voices' }))
    expect(installer.fn).toHaveBeenCalledTimes(1)
  })

  it('names the languages this device can read', () => {
    tts.voices = [{ id: 'v1', name: 'Anna', lang: 'de-DE', local: true }, { id: 'v2', name: 'Bob', lang: 'en-US', local: true }]
    render(<ReadAloudCard />)
    expect(screen.getByText(/This device can read English, German\./)).toBeTruthy()
  })

  it('leaves "Allow online voices" to Advanced', () => {
    tts.voices = [{ id: 'v1', name: 'Anna', lang: 'de-DE', local: true }, { id: 'v2', name: 'Kyoko', lang: 'ja-JP', local: false }]
    render(<ReadAloudCard />)
    expect(screen.queryByRole('checkbox', { name: /Allow online voices/ })).toBeNull()
  })
})

describe('ReadAloudCard voice-conversation hint', () => {
  it('says a conversation reads every reply', () => {
    render(<ReadAloudCard />)
    expect(screen.getByText('Every reply in a voice conversation')).toBeTruthy()
  })
})
