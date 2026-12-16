import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { SttModel, VoiceStatus } from '@contract/voice'
import { SpeechRecognitionCard } from './SpeechRecognitionCard'

const MB = 1024 ** 2
const mutations = {
  downloadModel: { mutate: vi.fn() },
  cancelDownload: { mutate: vi.fn() },
  deleteModel: { mutate: vi.fn() },
}
const voice: { data: VoiceStatus | undefined; isError: boolean; refetch: () => void } = { data: undefined, isError: false, refetch: vi.fn() }
const save = { mutate: vi.fn(), isPending: false }
const settings: { speechToText?: { model: string; language: string; serverPath: string; gpu: boolean; conversationModel: string } } = {}

vi.mock('../../../lib/voice/voice-queries', () => ({
  useVoiceStatus: () => voice,
  useVoiceSetup: () => mutations,
}))
vi.mock('../../../lib/queries', () => ({
  useSettings: () => ({ query: { data: settings }, save }),
  useStatus: () => ({ data: { model: null } }),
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

const saveSettings = (o: Partial<NonNullable<typeof settings.speechToText>>) => {
  settings.speechToText = { model: 'tiny', language: 'en', serverPath: '', gpu: false, conversationModel: '', ...o }
}

const onSetUp = vi.fn()
const renderCard = () => render(<SpeechRecognitionCard onSetUp={onSetUp} />)
const statusLine = () => screen.getByRole('status').textContent
const modelPicker = () => screen.queryByRole('combobox', { name: 'Model' }) as HTMLSelectElement | null
const optionTexts = (select: HTMLSelectElement) => [...select.options].map((o) => [o.value, o.textContent])

beforeEach(() => {
  vi.clearAllMocks()
  voice.data = status()
  voice.isError = false
  delete settings.speechToText
})

describe('SpeechRecognitionCard status line', () => {
  it('is in the card header, beside the title', () => {
    voice.data = status({ available: true, server: { source: 'managed' } })
    renderCard()
    const header = screen.getByRole('heading', { level: 2, name: 'Speech recognition' }).parentElement as HTMLElement
    expect(within(header).getByRole('status')).toBeTruthy()
  })

  it('says Not set up and offers Set up, which opens Advanced, when there is no speech-to-text server', async () => {
    renderCard()
    expect(statusLine()).toBe('Not set up')
    await userEvent.click(screen.getByRole('button', { name: 'Set up' }))
    expect(onSetUp).toHaveBeenCalledTimes(1)
  })

  it.each(['homebrew', 'build'] as const)('offers Set up when the server is missing and the %s hint says how to get one', (hint) => {
    voice.data = status({ server: { installable: false, hint } })
    renderCard()
    expect(screen.getByRole('button', { name: 'Set up' })).toBeTruthy()
  })

  it('explains, with no Set up, an Android app built without speech-to-text', () => {
    voice.data = status({ server: { installable: false, hint: 'android' } })
    renderCard()
    expect(statusLine()).toBe('Not set up')
    expect(screen.getByText(/This build of the app was made without speech-to-text\. A model that hears audio can still take your voice messages/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Set up' })).toBeNull()
  })

  it('says Not set up with no Set up button when the server is there but no model is', () => {
    voice.data = status({ server: { source: 'managed' }, models: [model('base')], model: '' })
    renderCard()
    expect(statusLine()).toBe('Not set up')
    expect(screen.queryByRole('button', { name: 'Set up' })).toBeNull()
  })

  it('says Ready, naming no device before whisper has started', () => {
    voice.data = status({ available: true, server: { source: 'managed' } })
    renderCard()
    expect(statusLine()).toBe('Ready')
    expect(screen.queryByRole('button', { name: 'Set up' })).toBeNull()
  })

  it('says Ready on the CPU', () => {
    voice.data = status({ available: true, server: { source: 'managed' }, runningOn: { device: 'cpu', name: 'CPU', backend: null, memory: null } })
    renderCard()
    expect(statusLine()).toBe('Ready · CPU')
  })

  it('names the card whisper is running on', () => {
    voice.data = status({ available: true, server: { source: 'managed' }, runningOn: { device: 'gpu', name: 'NVIDIA GeForce RTX 5070 Ti', backend: 'cuda', memory: 'dedicated' } })
    renderCard()
    expect(statusLine()).toBe('Ready · GPU (NVIDIA GeForce RTX 5070 Ti)')
  })

  it('says a GPU that shares system memory does so', () => {
    voice.data = status({ available: true, server: { source: 'managed' }, runningOn: { device: 'gpu', name: 'Intel(R) Graphics', backend: 'vulkan', memory: 'shared' } })
    renderCard()
    expect(statusLine()).toBe('Ready · GPU (Intel(R) Graphics, shares system memory)')
  })

  it('says the GPU is being prepared while the daemon warms it with the switch on, instead of where whisper runs', () => {
    saveSettings({ gpu: true })
    voice.data = status({ available: true, server: { source: 'managed' }, runningOn: { device: 'gpu', name: 'RTX', backend: 'cuda', memory: 'dedicated' }, gpuWarmup: { model: 'base.en', backend: 'cuda' } })
    renderCard()
    expect(statusLine()).toBe('Preparing the GPU…')
  })

  it('does not say the GPU is being prepared while the switch is off', () => {
    saveSettings({ gpu: false })
    voice.data = status({ available: true, server: { source: 'managed' }, gpuWarmup: { model: 'base.en', backend: 'cuda' } })
    renderCard()
    expect(statusLine()).toBe('Ready')
  })

  it('says the speech model is loading while whisper starts', () => {
    voice.data = status({ available: true, server: { source: 'managed' }, state: 'starting' })
    renderCard()
    expect(statusLine()).toBe('Loading the speech model…')
  })

  it('shows Loading… before the first answer, and no rows', () => {
    voice.data = undefined
    renderCard()
    expect(statusLine()).toBe('Loading…')
    expect(modelPicker()).toBeNull()
  })

  it('says it cannot be set up when the status is unreadable, with no rows', () => {
    voice.data = undefined
    voice.isError = true
    renderCard()
    expect(screen.getByText('Speech-to-text cannot be set up from this device.')).toBeTruthy()
    expect(screen.queryByRole('combobox', { name: 'Spoken language' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Manage models…' })).toBeNull()
  })

  it('shows the last problem', () => {
    voice.data = status({ error: 'Port busy' })
    renderCard()
    expect(screen.getByText('Last problem: Port busy')).toBeTruthy()
  })

  it('is the only status line in the card', () => {
    voice.data = status({ available: true, server: { source: 'managed' }, runningOn: { device: 'cpu', name: 'CPU', backend: null, memory: null } })
    renderCard()
    expect(screen.getAllByRole('status')).toHaveLength(1)
    expect(screen.queryByText(/^Uses .* on the (CPU|GPU)$/)).toBeNull()
  })
})

describe('SpeechRecognitionCard model', () => {
  it('lists only the installed models, the one in use chosen', () => {
    voice.data = status({ models: [model('tiny', { installed: true }), model('base', { installed: true }), model('small')], model: 'base' })
    renderCard()
    const picker = modelPicker() as HTMLSelectElement
    expect(optionTexts(picker)).toEqual([['tiny', 'TINY'], ['base', 'BASE']])
    expect(picker.value).toBe('base')
  })

  it('saves a new model choice', async () => {
    voice.data = status({ models: [model('tiny', { installed: true }), model('base', { installed: true })] })
    renderCard()
    await userEvent.selectOptions(modelPicker()!, 'base')
    expect(save.mutate.mock.calls[0][0]).toEqual({ speechToText: { model: 'base' } })
  })

  it('offers the recommended model to download when none is installed, and downloads it', async () => {
    voice.data = status({ models: [model('tiny'), model('base', { recommended: true, label: 'Base' })], model: '' })
    renderCard()
    expect(modelPicker()).toBeNull()
    expect(screen.getByText('Base')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Download Base' }))
    expect(mutations.downloadModel.mutate).toHaveBeenCalledWith('base', expect.anything())
  })

  it('shows a download in flight with its progress, and cancels it', async () => {
    voice.data = status({ downloading: { model: 'base', phase: 'downloading', pct: 0.42 } })
    renderCard()
    expect(screen.getByText('Downloading BASE…')).toBeTruthy()
    expect(screen.getByText('42%')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel downloading BASE' }))
    expect(mutations.cancelDownload.mutate).toHaveBeenCalledWith('base', expect.anything())
  })

  it('says why the last download failed', () => {
    voice.data = status({ downloadError: { model: 'base', message: 'Checksum mismatch' } })
    renderCard()
    expect(screen.getByText('BASE did not download: Checksum mismatch')).toBeTruthy()
  })

  it('keeps the catalog out of the card', () => {
    renderCard()
    expect(screen.queryByRole('list')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Delete TINY' })).toBeNull()
  })
})

describe('SpeechRecognitionCard: the model for voice conversations', () => {
  const ON_CPU = { device: 'cpu', reason: 'not_enough_vram', freeVramMb: 300, needMb: 1300, memory: 'dedicated' } as const
  const ON_GPU = { device: 'gpu', reason: 'ok', freeVramMb: 9000, needMb: 1300, memory: 'dedicated' } as const
  const LARGE = model('large', { label: 'Large', installed: true })
  const BASE_EN = model('base.en', { label: 'Base (English)' })
  const saveConversationModel = (conversationModel: string) => saveSettings({ model: 'large', gpu: true, conversationModel })
  const ready = (o: Partial<Omit<VoiceStatus['stt'], 'server'>> = {}) => status({
    available: true, server: { source: 'managed' }, model: 'large', models: [LARGE, BASE_EN],
    modelFor: { dictation: 'large', conversation: 'large' }, nextDevice: ON_CPU, conversationLightModel: 'base.en', ...o,
  })
  const picker = () => screen.queryByRole('combobox', { name: 'In conversations' }) as HTMLSelectElement | null
  const lightDownload = () => screen.queryByRole('button', { name: 'Download Base (English) for voice conversations' })

  it('offers Automatic, naming the model it uses and where, and each installed model', () => {
    voice.data = ready({ models: [LARGE, model('tiny', { label: 'Tiny', installed: true }), BASE_EN] })
    renderCard()
    expect(optionTexts(picker()!)).toEqual([['', 'Automatic · Large on the CPU'], ['large', 'Large'], ['tiny', 'Tiny']])
  })

  it('names the model Automatic uses on the GPU', () => {
    voice.data = ready({ nextDevice: ON_GPU })
    renderCard()
    expect(picker()!.options[0].textContent).toBe('Automatic · Large on the GPU')
  })

  it('names the light model Automatic switched to', () => {
    voice.data = ready({ models: [LARGE, { ...BASE_EN, installed: true }], modelFor: { dictation: 'large', conversation: 'base.en' } })
    renderCard()
    expect(picker()!.options[0].textContent).toBe('Automatic · Base (English) on the CPU')
  })

  it('says where a conversation runs on the model the user picked', () => {
    voice.data = ready({ nextDevice: ON_GPU, modelFor: { dictation: 'large', conversation: 'large' } })
    saveConversationModel('large')
    renderCard()
    expect(optionTexts(picker()!)).toEqual([['', 'Automatic'], ['large', 'Large on the GPU']])
  })

  it('says the picked model runs on the CPU when the next start is there', () => {
    voice.data = ready({ models: [LARGE, { ...BASE_EN, installed: true }], modelFor: { dictation: 'large', conversation: 'base.en' } })
    saveConversationModel('base.en')
    renderCard()
    expect(picker()!.selectedOptions[0].textContent).toBe('Base (English) on the CPU')
  })

  it('says only Automatic while a model of the user\'s own is chosen', () => {
    voice.data = ready()
    saveConversationModel('large')
    renderCard()
    expect(picker()!.options[0].textContent).toBe('Automatic')
  })

  it('shows the saved choice, Automatic when nothing is saved', () => {
    voice.data = ready()
    const { unmount } = renderCard()
    expect(picker()!.value).toBe('')
    unmount()
    saveConversationModel('large')
    renderCard()
    expect(picker()!.value).toBe('large')
  })

  it('shows a saved model that is no longer installed as such, treats it as Automatic, and Automatic is one change away', async () => {
    voice.data = ready({ models: [LARGE, BASE_EN, model('small.en', { label: 'Small (English)' })] })
    saveConversationModel('small.en')
    renderCard()
    const select = picker()!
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
  })

  it('is not offered before speech-to-text is set up', () => {
    voice.data = status({ available: false, conversationLightModel: 'base.en' })
    renderCard()
    expect(picker()).toBeNull()
  })

  it('offers to download the light model Automatic wants on the CPU, and downloads exactly that one', async () => {
    voice.data = ready()
    renderCard()
    await userEvent.click(lightDownload()!)
    expect(mutations.downloadModel.mutate).toHaveBeenCalledWith('base.en', expect.anything())
  })

  it.each([
    ['the light model is installed', () => ready({ models: [LARGE, { ...BASE_EN, installed: true }] })],
    ['the daemon names no light model', () => ready({ conversationLightModel: '' })],
    ['the next start is on the GPU', () => ready({ nextDevice: ON_GPU })],
  ])('offers no light-model download when %s', (_case, make) => {
    voice.data = make()
    renderCard()
    expect(screen.queryByRole('button', { name: /for voice conversations$/ })).toBeNull()
  })

  it('offers no download when a model is chosen instead of Automatic', () => {
    voice.data = ready()
    saveConversationModel('large')
    renderCard()
    expect(lightDownload()).toBeNull()
  })
})

describe('SpeechRecognitionCard language and GPU', () => {
  const next = (reason: 'no_gpu_build' | 'not_enough_vram' | 'ok', freeVramMb: number | null = null, needMb = 556) =>
    ({ device: reason === 'ok' ? 'gpu' : 'cpu', reason, freeVramMb, needMb, memory: 'dedicated' } as const)
  const gpuBuild = (state: 'installed' | 'available' | 'none') =>
    ({ state, backend: state === 'none' ? null : 'cuda', sizeBytes: null, installing: null, installError: null } as const)
  const anyGpuLine = () => screen.queryByText(/^(Running on |On, but |There is no GPU build)/)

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

  it('says to install the GPU build when this build has no GPU support and one is available', () => {
    saveSettings({ gpu: true })
    voice.data = status({ server: { source: 'managed', gpuBuild: gpuBuild('available') }, nextDevice: next('no_gpu_build') })
    renderCard()
    expect(screen.getByText('On, but this whisper build has no GPU support. Install the GPU build in Advanced.')).toBeTruthy()
  })

  it('says how much GPU memory is free and needed when there is not enough', () => {
    saveSettings({ gpu: true })
    voice.data = status({ server: { source: 'managed', gpuBuild: gpuBuild('installed') }, nextDevice: next('not_enough_vram', 480, 556) })
    renderCard()
    expect(screen.getByText('On, but there is not enough free GPU memory (480 MB free, 556 MB needed). Using the CPU.')).toBeTruthy()
  })

  it('says there is no GPU build for this computer, even where the switch itself is not offered', () => {
    saveSettings({ gpu: true })
    voice.data = status({ server: { source: 'managed', gpu: false, gpuBuild: gpuBuild('none') }, nextDevice: next('no_gpu_build') })
    renderCard()
    expect(screen.getByText('There is no GPU build of whisper.cpp for this computer. Using the CPU.')).toBeTruthy()
  })

  it('says nothing about the GPU under the switch while it is off', () => {
    saveSettings({ gpu: false })
    voice.data = status({ server: { source: 'managed', gpuBuild: gpuBuild('available') }, nextDevice: next('no_gpu_build') })
    renderCard()
    expect(anyGpuLine()).toBeNull()
  })

  it('leaves where whisper runs to the status line, not the GPU row', () => {
    saveSettings({ gpu: true })
    voice.data = status({ available: true, server: { source: 'managed', gpuBuild: gpuBuild('installed') }, runningOn: { device: 'gpu', name: 'RTX', backend: 'cuda', memory: 'dedicated' }, nextDevice: next('ok') })
    renderCard()
    expect(anyGpuLine()).toBeNull()
  })

  it('says nothing about too little GPU memory while whisper is running on the GPU (its own memory counts as used)', () => {
    saveSettings({ gpu: true })
    voice.data = status({ available: true, server: { source: 'managed', gpuBuild: gpuBuild('installed') }, runningOn: { device: 'gpu', name: 'NVIDIA GeForce RTX 5070 Ti', backend: 'cuda', memory: 'dedicated' }, nextDevice: next('not_enough_vram', 300, 812) })
    renderCard()
    expect(statusLine()).toBe('Ready · GPU (NVIDIA GeForce RTX 5070 Ti)')
    expect(anyGpuLine()).toBeNull()
    expect(screen.queryByText(/Using the CPU/)).toBeNull()
  })

  it('says nothing about a missing GPU build while whisper is running on the GPU', () => {
    saveSettings({ gpu: true })
    voice.data = status({ available: true, server: { source: 'managed', gpuBuild: gpuBuild('available') }, runningOn: { device: 'gpu', name: 'RTX', backend: 'cuda', memory: 'dedicated' }, nextDevice: next('no_gpu_build') })
    renderCard()
    expect(anyGpuLine()).toBeNull()
  })

  it('says exactly "Preparing the GPU…", and no CPU fallback, while a warm-up holds the GPU memory', () => {
    saveSettings({ gpu: true })
    voice.data = status({ available: true, server: { source: 'managed', gpuBuild: gpuBuild('installed') }, runningOn: { device: 'cpu', name: 'CPU', backend: null, memory: null }, nextDevice: next('not_enough_vram', 300, 812), gpuWarmup: { model: 'base.en', backend: 'cuda' } })
    renderCard()
    expect(screen.getAllByText('Preparing the GPU…')).toHaveLength(1)
    expect(anyGpuLine()).toBeNull()
    expect(screen.queryByText(/Using the CPU/)).toBeNull()
  })

  it('keeps showing why the GPU was given up on beside the memory line', () => {
    saveSettings({ gpu: true })
    voice.data = status({ server: { source: 'managed', gpuError: 'whisper could not use the GPU.', gpuBuild: gpuBuild('installed') }, nextDevice: next('not_enough_vram', 30, 556) })
    renderCard()
    expect(screen.getByText('whisper could not use the GPU.')).toBeTruthy()
    expect(screen.getByText(/^On, but there is not enough free GPU memory/)).toBeTruthy()
  })

  it('leaves the server install to Advanced', () => {
    renderCard()
    expect(screen.queryByRole('button', { name: 'Install whisper.cpp' })).toBeNull()
  })
})

describe('SpeechRecognitionCard: Manage models', () => {
  const dialog = () => screen.queryByRole('dialog', { name: 'Speech recognition models' })

  it('opens the catalog in a dialog and closes it on Esc', async () => {
    renderCard()
    expect(dialog()).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Manage models…' }))
    expect(within(dialog()!).getByRole('button', { name: 'Download BASE' })).toBeTruthy()
    await userEvent.keyboard('{Escape}')
    expect(dialog()).toBeNull()
  })

  it('closes on its Close button and gives focus back to Manage models…', async () => {
    renderCard()
    const manage = screen.getByRole('button', { name: 'Manage models…' })
    await userEvent.click(manage)
    await userEvent.click(within(dialog()!).getByRole('button', { name: 'Close' }))
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(manage)
  })

  it('stays open, with focus inside, when one status poll fails after a good one', async () => {
    const { rerender } = renderCard()
    await userEvent.click(screen.getByRole('button', { name: 'Manage models…' }))
    const download = within(dialog()!).getByRole('button', { name: 'Download BASE' })
    download.focus()
    voice.isError = true
    rerender(<SpeechRecognitionCard onSetUp={onSetUp} />)
    expect(dialog()).toBeTruthy()
    expect(dialog()!.contains(document.activeElement)).toBe(true)
    expect(screen.queryByText('Speech-to-text cannot be set up from this device.')).toBeNull()
  })

  it('downloads and deletes from the dialog', async () => {
    renderCard()
    await userEvent.click(screen.getByRole('button', { name: 'Manage models…' }))
    await userEvent.click(within(dialog()!).getByRole('button', { name: 'Download BASE' }))
    expect(mutations.downloadModel.mutate).toHaveBeenCalledWith('base', expect.anything())
    await userEvent.click(within(dialog()!).getByRole('button', { name: 'Delete TINY' }))
    expect(mutations.deleteModel.mutate).toHaveBeenCalledWith('tiny', expect.anything())
  })
})
