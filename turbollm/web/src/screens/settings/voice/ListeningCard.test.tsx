import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { SttModel, VoiceStatus } from '@contract/voice'
import { useVoiceStore } from '../../../stores/voice'
import { ListeningCard } from './ListeningCard'

const MB = 1024 ** 2
const mutations = {
  downloadModel: { mutate: vi.fn() },
  cancelDownload: { mutate: vi.fn() },
  deleteModel: { mutate: vi.fn() },
}
const voice: { data: VoiceStatus | undefined; isError: boolean; refetch: () => void } = { data: undefined, isError: false, refetch: vi.fn() }
const save = { mutate: vi.fn(), isPending: false }
const loaded: { model: { audio?: boolean; audioOut?: boolean } | null } = { model: null }
const settings: { speechToText?: { model: string; language: string; serverPath: string; gpu: boolean; conversationModel: string } } = {}

vi.mock('../../../lib/voice/voice-queries', () => ({
  useVoiceStatus: () => voice,
  useVoiceSetup: () => mutations,
}))
vi.mock('../../../lib/queries', () => ({
  useSettings: () => ({ query: { data: settings }, save }),
  useStatus: () => ({ data: { model: loaded.model } }),
}))
vi.mock('../../../components/ui/sonner', () => ({ toast: { error: vi.fn() } }))

const model = (id: string, o: Partial<SttModel> = {}): SttModel => ({
  id, label: id.toUpperCase(), sizeBytes: 100 * MB, multilingual: true, note: 'fast', installed: false, vramMb: 0, ...o,
})

function status(o: { server?: Partial<VoiceStatus['stt']['server']> } & Partial<Omit<VoiceStatus['stt'], 'server'>> = {}): VoiceStatus {
  const { server, ...rest } = o
  return {
    stt: {
      available: false, state: 'stopped', error: null,
      server: { source: null, version: '', installable: true, hint: null, customMissing: false, gpu: true, gpuError: null, installing: null, installError: null, gpuBuild: { state: 'none', backend: null, sizeBytes: null, installing: null, installError: null }, ...server },
      runningOn: null, nextDevice: null, gpuWarmup: null, modelFor: { dictation: 'tiny', conversation: 'tiny' }, conversationLightModel: '',
      model: 'tiny',
      models: [model('tiny', { installed: true }), model('base', { recommended: true })],
      downloading: null, downloadError: null,
      ...rest,
    },
  }
}

const onSetUp = vi.fn()
const renderCard = () => render(<ListeningCard onSetUp={onSetUp} />)

beforeEach(() => {
  vi.clearAllMocks()
  voice.data = status()
  voice.isError = false
  delete settings.speechToText
  loaded.model = null
  useVoiceStore.setState({ audioMode: 'ask', autoSend: false, autoStop: true })
})

describe('ListeningCard status', () => {
  it('says Not set up and offers Set up, which opens Advanced, when there is no speech-to-text server', async () => {
    renderCard()
    expect(screen.getByText('Not set up')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Set up' }))
    expect(onSetUp).toHaveBeenCalledTimes(1)
  })

  it.each(['homebrew', 'build'] as const)('offers Set up when the server is missing and the %s hint says how to get one', (hint) => {
    voice.data = status({ server: { installable: false, hint } })
    renderCard()
    expect(screen.getByRole('button', { name: 'Set up' })).toBeTruthy()
  })

  it('explains on the status line, with no Set up, an Android app built without speech-to-text', () => {
    voice.data = status({ server: { installable: false, hint: 'android' } })
    renderCard()
    expect(screen.getByText('Not set up')).toBeTruthy()
    expect(screen.getByText(/This build of the app was made without speech-to-text\. A model that hears audio can still take your voice messages/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Set up' })).toBeNull()
  })

  it('says Not set up with no Set up button when the server is there but no model is', () => {
    voice.data = status({ server: { source: 'managed' }, models: [model('base')], model: '' })
    renderCard()
    expect(screen.getByText('Not set up')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Set up' })).toBeNull()
  })

  it('says Ready and hides Set up when a recording can be transcribed', () => {
    voice.data = status({ available: true, server: { source: 'managed' } })
    renderCard()
    expect(screen.getByText('Ready')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Set up' })).toBeNull()
  })

  it('says it cannot be set up when the status is unreadable', () => {
    voice.data = undefined
    voice.isError = true
    renderCard()
    expect(screen.getByText('Speech-to-text cannot be set up from this device.')).toBeTruthy()
    expect(screen.queryByRole('combobox', { name: 'Spoken language' })).toBeNull()
  })

  it('shows Loading… before the first answer', () => {
    voice.data = undefined
    renderCard()
    expect(screen.getByText('Loading…')).toBeTruthy()
  })

  it('shows the last problem and the loading state', () => {
    voice.data = status({ error: 'Port busy', state: 'starting' })
    renderCard()
    expect(screen.getByText('Last problem: Port busy')).toBeTruthy()
    expect(screen.getByText('Loading the speech model…')).toBeTruthy()
  })
})

describe('ListeningCard speech-to-text', () => {
  it('saves a new model choice', async () => {
    voice.data = status({ models: [model('tiny', { installed: true }), model('base', { installed: true })] })
    renderCard()
    await userEvent.click(screen.getByRole('radio', { name: 'Use BASE' }))
    expect(save.mutate.mock.calls[0][0]).toEqual({ speechToText: { model: 'base' } })
  })

  it('while one model downloads, blocks other downloads, cancels it, and deletes an installed one', async () => {
    voice.data = status({ models: [model('tiny', { installed: true }), model('base'), model('small')], downloading: { model: 'small', phase: 'downloading', pct: 0.5 } })
    renderCard()
    await userEvent.click(screen.getByRole('button', { name: 'Download BASE' }))
    expect(mutations.downloadModel.mutate).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel downloading SMALL' }))
    expect(mutations.cancelDownload.mutate).toHaveBeenCalledWith('small', expect.anything())
    await userEvent.click(screen.getByRole('button', { name: 'Delete TINY' }))
    expect(mutations.deleteModel.mutate).toHaveBeenCalledWith('tiny', expect.anything())
  })

  it('downloads a model when nothing else is downloading', async () => {
    renderCard()
    await userEvent.click(screen.getByRole('button', { name: 'Download BASE' }))
    expect(mutations.downloadModel.mutate).toHaveBeenCalledWith('base', expect.anything())
  })

  it('saves the spoken language and the GPU choice', async () => {
    renderCard()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Spoken language' }), 'de')
    expect(save.mutate.mock.calls[0][0]).toEqual({ speechToText: { language: 'de' } })
    await userEvent.click(screen.getByRole('checkbox', { name: /Use the GPU/ }))
    expect(save.mutate.mock.calls[1][0]).toEqual({ speechToText: { gpu: true } })
  })

  it('shows why the GPU was given up on', () => {
    voice.data = status({ server: { source: 'bundled', gpuError: 'whisper could not run on the GPU.' } })
    renderCard()
    expect(screen.getByText('whisper could not run on the GPU.')).toBeTruthy()
  })

  it('leaves the server install to Advanced', () => {
    renderCard()
    expect(screen.queryByRole('button', { name: 'Install whisper.cpp' })).toBeNull()
  })
})

describe('ListeningCard: the model for voice conversations', () => {
  const ON_CPU = { device: 'cpu', reason: 'not_enough_vram', freeVramMb: 300, needMb: 1300, memory: 'dedicated' } as const
  const ON_GPU = { device: 'gpu', reason: 'ok', freeVramMb: 9000, needMb: 1300, memory: 'dedicated' } as const
  const LARGE = model('large', { label: 'Large', installed: true })
  const BASE_EN = model('base.en', { label: 'Base (English)' })
  const saveConversationModel = (conversationModel: string) => {
    settings.speechToText = { model: 'large', language: 'en', serverPath: '', gpu: true, conversationModel }
  }
  const ready = (o: Partial<Omit<VoiceStatus['stt'], 'server'>> = {}) => status({
    available: true, server: { source: 'managed' }, model: 'large', models: [LARGE, BASE_EN],
    modelFor: { dictation: 'large', conversation: 'large' }, nextDevice: ON_CPU, conversationLightModel: 'base.en', ...o,
  })
  const picker = () => screen.queryByRole('combobox', { name: 'For voice conversations' })
  const lightDownload = () => screen.queryByRole('button', { name: 'Download Base (English) for voice conversations' })

  it('offers Automatic and each installed model', () => {
    voice.data = ready({ models: [LARGE, model('tiny', { label: 'Tiny', installed: true }), BASE_EN] })
    renderCard()
    const options = Array.from(picker()!.querySelectorAll('option')).map((o) => [o.value, o.textContent])
    expect(options).toEqual([['', 'Automatic (recommended)'], ['large', 'Large'], ['tiny', 'Tiny']])
  })

  it('shows the saved choice, Automatic when nothing is saved', () => {
    voice.data = ready()
    const { unmount } = renderCard()
    expect((picker() as HTMLSelectElement).value).toBe('')
    unmount()
    saveConversationModel('large')
    renderCard()
    expect((picker() as HTMLSelectElement).value).toBe('large')
  })

  it('shows a saved model that is no longer installed as such, treats it as Automatic, and Automatic is one change away', async () => {
    voice.data = ready({ models: [LARGE, BASE_EN, model('small.en', { label: 'Small (English)' })] })
    saveConversationModel('small.en')
    renderCard()
    const select = picker() as HTMLSelectElement
    expect(select.value).toBe('small.en')
    expect(select.selectedOptions[0].textContent).toBe('Small (English) (not installed, using Automatic)')
    expect(lightDownload()).toBeTruthy()
    await userEvent.selectOptions(select, '')
    expect(save.mutate.mock.calls[0][0]).toEqual({ speechToText: { conversationModel: '' } })
  })

  it('saves the choice to speechToText.conversationModel', async () => {
    voice.data = ready()
    renderCard()
    await userEvent.selectOptions(picker()!, 'large')
    expect(save.mutate.mock.calls[0][0]).toEqual({ speechToText: { conversationModel: 'large' } })
    await userEvent.selectOptions(picker()!, '')
    expect(save.mutate.mock.calls[1][0]).toEqual({ speechToText: { conversationModel: '' } })
  })

  it('is not offered before speech-to-text is set up', () => {
    voice.data = status({ available: false, conversationLightModel: 'base.en' })
    renderCard()
    expect(picker()).toBeNull()
  })

  it('says which model a conversation uses and that it runs on the CPU', () => {
    voice.data = ready({ models: [LARGE, { ...BASE_EN, installed: true }], modelFor: { dictation: 'large', conversation: 'base.en' } })
    renderCard()
    expect(screen.getByText('Uses Base (English) on the CPU')).toBeTruthy()
  })

  it('says which model a conversation uses and that it runs on the GPU', () => {
    voice.data = ready({ nextDevice: ON_GPU })
    renderCard()
    expect(screen.getByText('Uses Large on the GPU')).toBeTruthy()
  })

  it('offers to download the light model Automatic wants on the CPU, and downloads exactly that one', async () => {
    voice.data = ready()
    saveConversationModel('')
    renderCard()
    await userEvent.click(lightDownload()!)
    expect(mutations.downloadModel.mutate).toHaveBeenCalledWith('base.en', expect.anything())
  })

  it('offers no download once the light model is installed', () => {
    voice.data = ready({ models: [LARGE, { ...BASE_EN, installed: true }] })
    renderCard()
    expect(lightDownload()).toBeNull()
  })

  it('offers no download when the daemon names no light model', () => {
    voice.data = ready({ conversationLightModel: '' })
    renderCard()
    expect(screen.queryByRole('button', { name: /for voice conversations$/ })).toBeNull()
  })

  it('offers no download when the next start is on the GPU', () => {
    voice.data = ready({ nextDevice: ON_GPU })
    renderCard()
    expect(lightDownload()).toBeNull()
  })

  it('offers no download when a model is chosen instead of Automatic', () => {
    voice.data = ready()
    saveConversationModel('large')
    renderCard()
    expect(lightDownload()).toBeNull()
  })
})

describe('ListeningCard: what the GPU switch really does', () => {
  const gpuSwitch = (gpu: boolean) => {
    settings.speechToText = { model: 'tiny', language: 'en', serverPath: '', gpu, conversationModel: '' }
  }
  const next = (reason: 'no_gpu_build' | 'not_enough_vram' | 'ok', freeVramMb: number | null = null, needMb = 556) =>
    ({ device: reason === 'ok' ? 'gpu' : 'cpu', reason, freeVramMb, needMb, memory: 'dedicated' } as const)
  const gpuBuild = (state: 'installed' | 'available' | 'none') =>
    ({ state, backend: state === 'none' ? null : 'cuda', sizeBytes: null, installing: null, installError: null } as const)
  const anyGpuLine = () => screen.queryByText(/^(Running on |On, but |There is no GPU build)/)

  it('names the card whisper is running on', () => {
    gpuSwitch(true)
    voice.data = status({ server: { source: 'managed', gpuBuild: gpuBuild('installed') }, runningOn: { device: 'gpu', name: 'NVIDIA GeForce RTX 5070 Ti', backend: 'cuda', memory: 'dedicated' }, nextDevice: next('ok') })
    renderCard()
    expect(screen.getByText('Running on NVIDIA GeForce RTX 5070 Ti')).toBeTruthy()
  })

  it('says a GPU that shares system memory does so', () => {
    gpuSwitch(true)
    voice.data = status({ server: { source: 'managed', gpuBuild: gpuBuild('installed') }, runningOn: { device: 'gpu', name: 'Intel(R) Graphics', backend: 'vulkan', memory: 'shared' }, nextDevice: next('ok') })
    renderCard()
    expect(screen.getByText('Running on Intel(R) Graphics (shares system memory)')).toBeTruthy()
  })

  it('adds nothing to the card name when the memory kind is unknown', () => {
    gpuSwitch(true)
    voice.data = status({ server: { source: 'managed', gpuBuild: gpuBuild('installed') }, runningOn: { device: 'gpu', name: 'Vulkan0', backend: 'vulkan', memory: null }, nextDevice: next('ok') })
    renderCard()
    expect(screen.getByText('Running on Vulkan0')).toBeTruthy()
  })

  it('says to install the GPU build when this build has no GPU support and one is available', () => {
    gpuSwitch(true)
    voice.data = status({ server: { source: 'managed', gpuBuild: gpuBuild('available') }, runningOn: { device: 'cpu', name: 'CPU', backend: null, memory: null }, nextDevice: next('no_gpu_build') })
    renderCard()
    expect(screen.getByText('On, but this whisper build has no GPU support. Install the GPU build in Advanced.')).toBeTruthy()
  })

  it('says how much GPU memory is free and needed when there is not enough', () => {
    gpuSwitch(true)
    voice.data = status({ server: { source: 'managed', gpuBuild: gpuBuild('installed') }, nextDevice: next('not_enough_vram', 480, 556) })
    renderCard()
    expect(screen.getByText('On, but there is not enough free GPU memory (480 MB free, 556 MB needed). Using the CPU.')).toBeTruthy()
  })

  it('says there is no GPU build for this computer, even where the switch itself is not offered', () => {
    gpuSwitch(true)
    voice.data = status({ server: { source: 'managed', gpu: false, gpuBuild: gpuBuild('none') }, nextDevice: next('no_gpu_build') })
    renderCard()
    expect(screen.getByText('There is no GPU build of whisper.cpp for this computer. Using the CPU.')).toBeTruthy()
    expect(screen.queryByText(/Preparing the GPU build/)).toBeNull()
  })

  it('says nothing about the GPU while the switch is off', () => {
    gpuSwitch(false)
    voice.data = status({ server: { source: 'managed', gpuBuild: gpuBuild('available') }, runningOn: { device: 'gpu', name: 'NVIDIA GeForce RTX 5070 Ti', backend: 'cuda', memory: 'dedicated' }, nextDevice: next('no_gpu_build') })
    renderCard()
    expect(anyGpuLine()).toBeNull()
  })

  it('says the GPU is being prepared while the daemon warms it, instead of where whisper runs', () => {
    gpuSwitch(true)
    voice.data = status({ server: { source: 'managed', gpuBuild: gpuBuild('installed') }, runningOn: { device: 'cpu', name: 'CPU', backend: null, memory: null }, nextDevice: next('ok'), gpuWarmup: { model: 'base.en', backend: 'cuda' } })
    renderCard()
    expect(screen.getByText('Preparing the GPU…')).toBeTruthy()
    expect(screen.queryByText(/^Running on /)).toBeNull()
  })

  it('replaces even a running-on line with the notice while a warm-up runs', () => {
    gpuSwitch(true)
    voice.data = status({ server: { source: 'managed', gpuBuild: gpuBuild('installed') }, runningOn: { device: 'gpu', name: 'NVIDIA GeForce RTX 5070 Ti', backend: 'cuda', memory: 'dedicated' }, nextDevice: next('ok'), gpuWarmup: { model: 'large-v3-turbo-q5_0', backend: 'cuda' } })
    renderCard()
    expect(screen.getByText('Preparing the GPU…')).toBeTruthy()
    expect(screen.queryByText('Running on NVIDIA GeForce RTX 5070 Ti')).toBeNull()
  })

  it('shows neither the notice nor a GPU line while the switch is off', () => {
    gpuSwitch(false)
    voice.data = status({ server: { source: 'managed', gpuBuild: gpuBuild('installed') }, runningOn: { device: 'gpu', name: 'NVIDIA GeForce RTX 5070 Ti', backend: 'cuda', memory: 'dedicated' }, nextDevice: next('ok'), gpuWarmup: { model: 'base.en', backend: 'cuda' } })
    renderCard()
    expect(screen.queryByText('Preparing the GPU…')).toBeNull()
    expect(anyGpuLine()).toBeNull()
  })

  it('keeps showing why the GPU was given up on beside the notice', () => {
    gpuSwitch(true)
    voice.data = status({ server: { source: 'managed', gpuError: 'whisper could not use the GPU.', gpuBuild: gpuBuild('installed') }, nextDevice: next('ok'), gpuWarmup: { model: 'base.en', backend: 'cuda' } })
    renderCard()
    expect(screen.getByText('Preparing the GPU…')).toBeTruthy()
    expect(screen.getByText('whisper could not use the GPU.')).toBeTruthy()
  })

  it('keeps showing why the GPU was given up on beside the line', () => {
    gpuSwitch(true)
    voice.data = status({ server: { source: 'managed', gpuError: 'whisper could not use the GPU.', gpuBuild: gpuBuild('installed') }, nextDevice: next('not_enough_vram', 30, 556) })
    renderCard()
    expect(screen.getByText('whisper could not use the GPU.')).toBeTruthy()
    expect(screen.getByText(/^On, but there is not enough free GPU memory/)).toBeTruthy()
  })
})

describe('ListeningCard voice messages', () => {
  it('writes the store from the audio-or-text select and both checkboxes', async () => {
    renderCard()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'When the model can hear audio' }), 'text')
    expect(useVoiceStore.getState().audioMode).toBe('text')
    await userEvent.click(screen.getByRole('checkbox', { name: /Stop recording when I stop talking/ }))
    expect(useVoiceStore.getState().autoStop).toBe(false)
    await userEvent.click(screen.getByRole('checkbox', { name: /Send as soon as I finish/ }))
    expect(useVoiceStore.getState().autoSend).toBe(true)
  })
})

describe('ListeningCard voice-conversation hints', () => {
  it('says what a conversation does with the audio-or-text choice only where it overrides it', () => {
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

  it('says a conversation sends recordings as audio to a model that hears when there is no speech-to-text', () => {
    loaded.model = { audio: true }
    voice.data = status({ available: false })
    renderCard()
    expect(screen.getByText('In a voice conversation: Send the recording as audio')).toBeTruthy()
  })

  it('says a conversation converts to text for a model that hears when speech-to-text is ready', () => {
    loaded.model = { audio: true }
    voice.data = status({ available: true, server: { source: 'managed' } })
    renderCard()
    expect(screen.getByText('In a voice conversation: Convert it to text')).toBeTruthy()
  })

  it('says stopping on silence and sending at once are always on in a conversation', () => {
    renderCard()
    expect(screen.getAllByText('Always on in a voice conversation')).toHaveLength(2)
  })
})
