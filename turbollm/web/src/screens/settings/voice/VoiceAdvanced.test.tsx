import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRef } from 'react'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { VoiceStatus } from '@contract/voice'
import { useVoiceStore } from '../../../stores/voice'
import { ApiError } from '../../../lib/api'
import { toast } from '../../../components/ui/sonner'
import { VoiceAdvanced, type VoiceAdvancedHandle } from './VoiceAdvanced'

const mutations = {
  installServer: { mutate: vi.fn() },
  cancelInstall: { mutate: vi.fn() },
  removeServer: { mutate: vi.fn() },
}
const voice: { data: VoiceStatus | undefined; isError: boolean; refetch: () => void } = { data: undefined, isError: false, refetch: vi.fn() }
const save = { mutate: vi.fn(), isPending: false }
const settings: { speechToText?: { model: string; language: string; serverPath: string; gpu: boolean } } = {}
const tts = { available: true, voices: [] as { id: string; name: string; lang: string; local: boolean }[] }

vi.mock('../../../lib/voice/voice-queries', () => ({
  useVoiceStatus: () => voice,
  useVoiceSetup: () => mutations,
}))
vi.mock('../../../lib/queries', () => ({
  useSettings: () => ({ query: { data: settings }, save }),
}))
vi.mock('../../../lib/voice/use-tts', () => ({
  useTtsAvailable: () => tts.available,
  useAllTtsVoices: () => tts.voices,
}))
vi.mock('../../../components/ui/sonner', () => ({ toast: { error: vi.fn() } }))

function status(server: Partial<VoiceStatus['stt']['server']> = {}): VoiceStatus {
  return {
    stt: {
      available: false, state: 'stopped', error: null,
      server: { source: null, version: '', installable: false, hint: null, customMissing: false, gpu: true, gpuError: null, installing: null, installError: null, gpuBuild: { state: 'none', backend: null, sizeBytes: null, installing: null, installError: null }, ...server },
      runningOn: null, nextDevice: null, gpuWarmup: null, modelFor: { dictation: 'tiny', conversation: 'tiny' }, conversationLightModel: '',
      model: 'tiny', models: [], downloading: null, downloadError: null,
    },
  }
}

const trigger = () => screen.getByRole('button', { name: 'Advanced' })
const openAdvanced = () => userEvent.click(trigger())

beforeEach(() => {
  vi.clearAllMocks()
  voice.data = status()
  voice.isError = false
  delete settings.speechToText
  tts.available = true
  tts.voices = []
  useVoiceStore.setState({ onlineVoices: false })
})

afterEach(() => vi.restoreAllMocks())

describe('VoiceAdvanced opening', () => {
  it('is closed by default', () => {
    voice.data = status({ installable: true })
    render(<VoiceAdvanced />)
    expect(trigger().getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('button', { name: 'Install whisper.cpp' })).toBeNull()
  })

  it('is open by default while the custom server path is missing', () => {
    voice.data = status({ customMissing: true })
    render(<VoiceAdvanced />)
    expect(trigger().getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('There is no file at the path set below.')).toBeTruthy()
  })

  it('is open by default while an install error shows', () => {
    voice.data = status({ installable: true, installError: 'Disk full' })
    render(<VoiceAdvanced />)
    expect(trigger().getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('Disk full')).toBeTruthy()
  })

  it('is not shown when speech-to-text cannot be set up here and there is no online voice to allow', () => {
    voice.data = undefined
    voice.isError = true
    render(<VoiceAdvanced />)
    expect(screen.queryByRole('button', { name: 'Advanced' })).toBeNull()
  })

  it('opens and scrolls to the speech-to-text server row when asked', () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView')
    const ref = createRef<VoiceAdvancedHandle>()
    voice.data = status({ installable: true })
    render(<VoiceAdvanced ref={ref} />)
    act(() => ref.current?.openAt('server'))
    expect(trigger().getAttribute('aria-expanded')).toBe('true')
    expect(scroll).toHaveBeenCalledTimes(1)
    expect((scroll.mock.contexts[0] as Element).textContent).toContain('whisper.cpp')
  })
})

describe('VoiceAdvanced speech-to-text server', () => {
  it('installs whisper.cpp', async () => {
    voice.data = status({ installable: true })
    render(<VoiceAdvanced />)
    await openAdvanced()
    await userEvent.click(screen.getByRole('button', { name: 'Install whisper.cpp' }))
    expect(mutations.installServer.mutate).toHaveBeenCalledTimes(1)
  })

  it('cancels an install in progress', async () => {
    voice.data = status({ installing: { phase: 'downloading', pct: 0.42 } })
    render(<VoiceAdvanced />)
    await openAdvanced()
    expect(screen.getByText('42%')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(mutations.cancelInstall.mutate).toHaveBeenCalledTimes(1)
  })

  it('removes a managed install', async () => {
    voice.data = status({ source: 'managed', version: 'b4567' })
    render(<VoiceAdvanced />)
    await openAdvanced()
    expect(screen.getByText('Installed by TurboLLM · build b4567')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(mutations.removeServer.mutate).toHaveBeenCalledTimes(1)
  })

  it('saves a custom server path through the speech-to-text settings and refreshes the status', async () => {
    render(<VoiceAdvanced />)
    await openAdvanced()
    await userEvent.click(screen.getByRole('button', { name: 'Use my own whisper-server' }))
    await userEvent.type(screen.getByLabelText('Path to whisper-server'), ' /opt/whisper-server ')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(save.mutate.mock.calls[0][0]).toEqual({ speechToText: { serverPath: '/opt/whisper-server' } })
    save.mutate.mock.calls[0][1].onSuccess()
    expect(voice.refetch).toHaveBeenCalledTimes(1)
  })

  it('hides the custom path for the app\'s bundled server when none was saved', async () => {
    voice.data = status({ source: 'bundled' })
    render(<VoiceAdvanced />)
    await openAdvanced()
    expect(screen.getByText('Included with the app')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Use my own whisper-server' })).toBeNull()
  })
})

describe('VoiceAdvanced: the GPU build row', () => {
  const CUDA_ZIP_BYTES = 684_913_404
  const gpuBuild = (o: Partial<VoiceStatus['stt']['server']['gpuBuild']>) =>
    ({ state: 'available', backend: 'cuda', sizeBytes: CUDA_ZIP_BYTES, installing: null, installError: null, ...o } as const)
  const managedWith = (o: Partial<VoiceStatus['stt']['server']['gpuBuild']>, server: Partial<VoiceStatus['stt']['server']> = {}) =>
    status({ source: 'managed', version: 'b4567', gpuBuild: gpuBuild(o), ...server })
  const gpuRowLabel = () => screen.queryByText(/^GPU build \(/)
  const renderOpen = async () => {
    render(<VoiceAdvanced />)
    await openAdvanced()
  }

  it('offers the GPU build for this machine with its download size, and installs it', async () => {
    voice.data = managedWith({})
    await renderOpen()
    expect(screen.getByText('GPU build (CUDA)')).toBeTruthy()
    expect(screen.getByText('Not installed · 653 MB')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Install the GPU build' }))
    expect(mutations.installServer.mutate).toHaveBeenCalledWith('gpu', expect.anything())
  })

  it('names the build by the backend the daemon reports, not by a vendor', async () => {
    voice.data = managedWith({ backend: 'vulkan' })
    await renderOpen()
    expect(screen.getByText('GPU build (Vulkan)')).toBeTruthy()
  })

  it('shows the GPU build install progress with a Cancel', async () => {
    voice.data = managedWith({ installing: { phase: 'downloading', pct: 0.37 } })
    await renderOpen()
    expect(screen.getByText('37%')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel installing the GPU build' }))
    expect(mutations.cancelInstall.mutate).toHaveBeenCalledTimes(1)
  })

  it('removes an installed GPU build', async () => {
    voice.data = managedWith({ state: 'installed' })
    await renderOpen()
    expect(screen.getByText('Installed')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Remove the GPU build' }))
    expect(mutations.removeServer.mutate).toHaveBeenCalledWith('gpu', expect.anything())
  })

  it('still offers to remove a GPU build left installed after the CPU build was removed', async () => {
    voice.data = status({ source: null, gpuBuild: gpuBuild({ state: 'installed' }) })
    await renderOpen()
    expect(screen.getByText('GPU build (CUDA)')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Install the GPU build' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Remove the GPU build' }))
    expect(mutations.removeServer.mutate).toHaveBeenCalledWith('gpu', expect.anything())
  })

  it('offers no GPU build to install without the managed CPU build beside it', async () => {
    voice.data = status({ source: null, gpuBuild: gpuBuild({}) })
    await renderOpen()
    expect(gpuRowLabel()).toBeNull()
  })

  it('shows why the GPU build install failed', async () => {
    voice.data = managedWith({ installError: 'The download was cut off.' })
    await renderOpen()
    expect(screen.getByText('The download was cut off.')).toBeTruthy()
  })

  it('shows the daemon\'s message when the CPU build is required first', async () => {
    voice.data = managedWith({})
    await renderOpen()
    await userEvent.click(screen.getByRole('button', { name: 'Install the GPU build' }))
    const { onError } = mutations.installServer.mutate.mock.calls[0][1] as { onError: (e: unknown) => void }
    onError(new ApiError('cpu_build_required', 'Install whisper.cpp first.', 409))
    expect(toast.error).toHaveBeenCalledWith('Install whisper.cpp first.')
  })

  it.each([
    ['there is no GPU build for this machine', managedWith({ state: 'none', backend: null, sizeBytes: null })],
    ['the daemon names no backend', managedWith({ backend: null })],
    ['the server is bundled with the app', managedWith({ state: 'installed', backend: 'vulkan', sizeBytes: null }, { source: 'bundled' })],
    ['the server was found on this machine', managedWith({}, { source: 'system' })],
    ['the server is the user\'s own', managedWith({}, { source: 'custom' })],
  ])('shows no GPU build row when %s', async (_why, data) => {
    voice.data = data
    await renderOpen()
    expect(gpuRowLabel()).toBeNull()
  })
})

describe('VoiceAdvanced online voices', () => {
  it('stores the choice when the device has both local and online voices', async () => {
    tts.voices = [{ id: 'v1', name: 'Anna', lang: 'de-DE', local: true }, { id: 'v2', name: 'Kyoko', lang: 'ja-JP', local: false }]
    render(<VoiceAdvanced />)
    await openAdvanced()
    await userEvent.click(screen.getByRole('checkbox', { name: /Allow online voices/ }))
    expect(useVoiceStore.getState().onlineVoices).toBe(true)
  })

  it('is not offered when the device has only one kind of voice', async () => {
    tts.voices = [{ id: 'v1', name: 'Anna', lang: 'de-DE', local: true }]
    render(<VoiceAdvanced />)
    await openAdvanced()
    expect(screen.queryByRole('checkbox', { name: /Allow online voices/ })).toBeNull()
  })

  it('is disabled when the device has no voice the browser can use', async () => {
    tts.available = false
    tts.voices = [{ id: 'v1', name: 'Anna', lang: 'de-DE', local: true }, { id: 'v2', name: 'Kyoko', lang: 'ja-JP', local: false }]
    render(<VoiceAdvanced />)
    await openAdvanced()
    expect((screen.getByRole('checkbox', { name: /Allow online voices/ }) as HTMLInputElement).disabled).toBe(true)
  })
})

describe('VoiceAdvanced: Wait after I stop mid-sentence', () => {
  const row = () => screen.queryByRole('combobox', { name: 'Wait after I stop mid-sentence' })

  beforeEach(() => useVoiceStore.setState({ conversation: true, turnPatienceMs: 3000 }))
  afterEach(() => useVoiceStore.setState({ conversation: false }))

  it('shows the current wait while voice conversations are on', async () => {
    render(<VoiceAdvanced />)
    await openAdvanced()
    expect((row() as HTMLSelectElement).value).toBe('3000')
  })

  it('writes the chosen wait to the store', async () => {
    render(<VoiceAdvanced />)
    await openAdvanced()
    await userEvent.selectOptions(row()!, '5000')
    expect(useVoiceStore.getState().turnPatienceMs).toBe(5000)
  })

  it('is offered even when there is no speech-to-text server or online voice row', async () => {
    voice.data = undefined
    voice.isError = true
    render(<VoiceAdvanced />)
    await openAdvanced()
    expect(row()).not.toBeNull()
  })

  it('says what the wait does on both paths: the most it waits through an unfinished-sounding pause, and after any pause only when neither speech model can run (X-8)', async () => {
    render(<VoiceAdvanced />)
    await openAdvanced()
    expect(screen.getByText(/waits at most through a pause that sounds unfinished/)).toBeTruthy()
    expect(screen.getByText(/If neither speech-detection model can run on this device, it waits this long after any pause, never less than 1\.6 s\./)).toBeTruthy()
  })

  it('is not shown while voice conversations are off', async () => {
    useVoiceStore.setState({ conversation: false })
    voice.data = status({ installable: true })
    render(<VoiceAdvanced />)
    await openAdvanced()
    expect(row()).toBeNull()
  })
})
