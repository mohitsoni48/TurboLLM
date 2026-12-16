import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useVoiceStore } from '../../../stores/voice'
import { VoiceMessagesCard } from './VoiceMessagesCard'

const voice: { data: { stt: { available: boolean } } | undefined } = { data: undefined }
const loaded: { model: { audio?: boolean; audioOut?: boolean } | null } = { model: null }

vi.mock('../../../lib/voice/voice-queries', () => ({ useVoiceStatus: () => voice }))
vi.mock('../../../lib/queries', () => ({ useStatus: () => ({ data: { model: loaded.model } }) }))

const renderCard = () => render(<VoiceMessagesCard />)
const audioMode = () => screen.getByRole('combobox', { name: 'Audio-capable models' }) as HTMLSelectElement

beforeEach(() => {
  voice.data = { stt: { available: false } }
  loaded.model = null
  useVoiceStore.setState({ audioMode: 'ask', autoSend: false, autoStop: true })
})

describe('VoiceMessagesCard', () => {
  it('is the card of the microphone button', () => {
    renderCard()
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Voice messages (mic button)')
  })

  it('writes the store from both checkboxes and the audio-or-text select', async () => {
    renderCard()
    await userEvent.click(screen.getByRole('checkbox', { name: /Stop when I stop talking/ }))
    expect(useVoiceStore.getState().autoStop).toBe(false)
    await userEvent.click(screen.getByRole('checkbox', { name: /Send as soon as I finish/ }))
    expect(useVoiceStore.getState().autoSend).toBe(true)
    await userEvent.selectOptions(audioMode(), 'text')
    expect(useVoiceStore.getState().audioMode).toBe('text')
  })

  it('offers the three audio-or-text choices in their order', () => {
    renderCard()
    expect([...audioMode().options].map((o) => o.value)).toEqual(['ask', 'audio', 'text'])
  })

  it('says stopping on silence and sending at once are always on in a conversation, one line each', () => {
    renderCard()
    expect(screen.getAllByText('Always on in a voice conversation')).toHaveLength(2)
  })
})

describe('VoiceMessagesCard: what a conversation does with the audio-or-text choice', () => {
  it('is said only where a conversation overrides it', () => {
    const { unmount } = renderCard()
    expect(screen.getByText('In a voice conversation: Convert it to text')).toBeTruthy()
    unmount()
    useVoiceStore.setState({ audioMode: 'text' })
    renderCard()
    expect(screen.queryByText(/^In a voice conversation:/)).toBeNull()
  })

  it('says a conversation sends recordings as audio to a loaded model that hears and speaks', () => {
    loaded.model = { audio: true, audioOut: true }
    useVoiceStore.setState({ audioMode: 'text' })
    renderCard()
    expect(screen.getByText('In a voice conversation: Send the recording as audio')).toBeTruthy()
  })

  it('says a conversation converts to text for a model that hears when speech-to-text is ready', () => {
    loaded.model = { audio: true }
    voice.data = { stt: { available: true } }
    renderCard()
    expect(screen.getByText('In a voice conversation: Convert it to text')).toBeTruthy()
  })
})
