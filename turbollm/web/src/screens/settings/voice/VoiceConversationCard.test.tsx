import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useVoiceStore } from '../../../stores/voice'
import { VoiceConversationCard } from './VoiceConversationCard'

type Server = { source: string | null; installable: boolean; hint: string | null; customMissing: boolean }
type RunningOn = { device: 'gpu' | 'cpu'; name: string; backend: 'cuda' | null; memory: 'dedicated' | null } | null
const voice: { data: { stt: { available: boolean; server: Server; runningOn?: RunningOn } } | undefined; isError: boolean } = { data: undefined, isError: false }
const noServer: Server = { source: null, installable: true, hint: null, customMissing: false }
const sttStatus = (available: boolean, server: Partial<Server> = {}) => ({ stt: { available, server: { ...noServer, ...server } } })
const tts = { available: true }
const loaded: { model: { audio?: boolean; audioOut?: boolean } | null } = { model: null }

vi.mock('../../../lib/voice/voice-queries', () => ({ useVoiceStatus: () => voice }))
vi.mock('../../../lib/voice/use-tts', () => ({ useTtsAvailable: () => tts.available }))
vi.mock('../../../lib/queries', () => ({ useStatus: () => ({ data: { model: loaded.model } }) }))

const onShowListening = vi.fn()
const renderCard = () => render(<VoiceConversationCard onShowListening={onShowListening} />)
const overridesList = () => screen.queryByRole('list', { name: 'While a conversation is on' })
const overrideTexts = () => within(overridesList() as HTMLElement).getAllByRole('listitem').map((li) => li.textContent)

beforeEach(() => {
  vi.clearAllMocks()
  voice.data = sttStatus(true, { source: 'managed' })
  voice.isError = false
  tts.available = true
  loaded.model = null
  useVoiceStore.setState({
    audioMode: 'text', autoStop: true, autoSend: true, readAloud: 'always', conversation: false, bargeIn: true, echoProfile: 'speakers',
  })
})

describe('VoiceConversationCard switch', () => {
  it('is labelled Beta, off by default, and toggles the conversation key', async () => {
    renderCard()
    expect(screen.getByText('Beta')).toBeTruthy()
    const toggle = screen.getByRole('checkbox', { name: /Hands-free voice conversation/ }) as HTMLInputElement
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
  const bargeInToggle = () => screen.getByRole('checkbox', { name: /Let me interrupt by speaking/ }) as HTMLInputElement
  const sensitivity = () => screen.getByRole('combobox', { name: 'Sensitivity' }) as HTMLSelectElement
  const asAndroidApp = () => {
    ;(globalThis as { TurboLLMNative?: unknown }).TurboLLMNative = { postMessage: () => {}, addEventListener: () => {} }
  }

  afterEach(() => {
    delete (globalThis as { TurboLLMNative?: unknown }).TurboLLMNative
  })

  it('lets the user interrupt by speaking, tuned for speakers, by default', () => {
    renderCard()
    expect(bargeInToggle().checked).toBe(true)
    expect(sensitivity().value).toBe('speakers')
  })

  it('saves turning interrupting by speaking off and on', async () => {
    renderCard()
    await userEvent.click(bargeInToggle())
    expect(useVoiceStore.getState().bargeIn).toBe(false)
    expect(localStorage.getItem('tllm.voice.bargeIn')).toBe('false')
    await userEvent.click(bargeInToggle())
    expect(localStorage.getItem('tllm.voice.bargeIn')).toBe('true')
  })

  it('saves the sensitivity picked', async () => {
    renderCard()
    await userEvent.selectOptions(sensitivity(), 'Headphones')
    expect(useVoiceStore.getState().echoProfile).toBe('headphones')
    expect(localStorage.getItem('tllm.voice.echoProfile')).toBe('headphones')
    await userEvent.selectOptions(sensitivity(), 'Speakers')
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

describe('VoiceConversationCard overrides', () => {
  it('lists nothing when the settings already match a conversation', () => {
    renderCard()
    expect(overridesList()).toBeNull()
  })

  it('lists exactly the settings a conversation overrides, with both values', () => {
    useVoiceStore.setState({ audioMode: 'ask', autoStop: false, autoSend: true, readAloud: 'off' })
    renderCard()
    expect(overrideTexts()).toEqual([
      'When the model can hear audio: Convert it to text (yours: Ask each time)',
      'Stop recording when I stop talking: always on (yours: off)',
      'Read typed replies aloud: Every reply (yours: Only when I ask)',
    ])
  })

  it('sends recordings as audio to a loaded model that hears and speaks', () => {
    loaded.model = { audio: true, audioOut: true }
    useVoiceStore.setState({ autoSend: false })
    renderCard()
    expect(overrideTexts()).toEqual([
      'When the model can hear audio: Send the recording as audio (yours: Convert it to text)',
      'Send as soon as I finish: always on (yours: off)',
    ])
  })
})

describe('VoiceConversationCard readiness', () => {
  it.each([
    [true, true, 'Speech-to-text is ready.', 'A voice can read the replies.'],
    [true, false, 'Speech-to-text is ready.', 'This device has no voice to read the replies.'],
    [false, true, 'Speech-to-text is not set up.', 'A voice can read the replies.'],
    [false, false, 'Speech-to-text is not set up.', 'This device has no voice to read the replies.'],
  ])('speech-to-text ready %s, a voice available %s', (sttReady, voiceReady, sttLine, voiceLine) => {
    voice.data = sttStatus(sttReady, sttReady ? { source: 'managed' } : {})
    tts.available = voiceReady
    renderCard()
    expect(screen.getByText(sttLine)).toBeTruthy()
    expect(screen.getByText(voiceLine)).toBeTruthy()
    expect(!!screen.queryByRole('button', { name: 'Set it up' })).toBe(!sttReady)
  })

  it.each([
    ['gpu', 'NVIDIA GeForce RTX 5070 Ti', 'cuda', 'dedicated', 'Speech-to-text is ready, on the GPU.'],
    ['cpu', 'CPU', null, null, 'Speech-to-text is ready, on the CPU.'],
  ] as const)('names the device speech-to-text runs on (%s)', (device, name, backend, memory, line) => {
    voice.data = { stt: { ...sttStatus(true, { source: 'managed' }).stt, runningOn: { device, name, backend, memory } } }
    renderCard()
    expect(screen.getByText(line)).toBeTruthy()
  })

  it('names no device before whisper has started', () => {
    voice.data = { stt: { ...sttStatus(true, { source: 'managed' }).stt, runningOn: null } }
    renderCard()
    expect(screen.getByText('Speech-to-text is ready.')).toBeTruthy()
  })

  it('leads to the Listening card when speech-to-text is not set up', async () => {
    voice.data = sttStatus(false)
    renderCard()
    await userEvent.click(screen.getByRole('button', { name: 'Set it up' }))
    expect(onShowListening).toHaveBeenCalledTimes(1)
  })

  it('says speech-to-text cannot be set up here, with no link, in an Android app built without it', () => {
    voice.data = sttStatus(false, { installable: false, hint: 'android' })
    renderCard()
    expect(screen.getByText('Speech-to-text cannot be set up from this device.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Set it up' })).toBeNull()
  })

  it('says speech-to-text cannot be set up here, with no link, when the voice status fails', () => {
    voice.data = undefined
    voice.isError = true
    renderCard()
    expect(screen.getByText('Speech-to-text cannot be set up from this device.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Set it up' })).toBeNull()
  })

  it('gives no speech-to-text verdict while the voice status is still loading', () => {
    voice.data = undefined
    renderCard()
    expect(screen.queryByText(/Speech-to-text/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Set it up' })).toBeNull()
  })
})
