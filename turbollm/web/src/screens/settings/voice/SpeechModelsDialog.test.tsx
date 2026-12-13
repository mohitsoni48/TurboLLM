import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { SttModel, VoiceStatus } from '@contract/voice'
import { SpeechModelsDialog } from './SpeechModelsDialog'

const MB = 1024 ** 2
const mutations = {
  downloadModel: { mutate: vi.fn() },
  cancelDownload: { mutate: vi.fn() },
  deleteModel: { mutate: vi.fn() },
}

vi.mock('../../../lib/voice/voice-queries', () => ({ useVoiceSetup: () => mutations }))
vi.mock('../../../components/ui/sonner', () => ({ toast: { error: vi.fn() } }))

type Stt = VoiceStatus['stt']
const model = (id: string, o: Partial<SttModel> = {}): SttModel => ({
  id, label: id.toUpperCase(), sizeBytes: 100 * MB, multilingual: true, note: 'fast', installed: false, vramMb: 0, ...o,
})
const catalog = (o: Partial<Pick<Stt, 'models' | 'downloading' | 'downloadError'>> = {}) => ({
  models: [model('tiny', { installed: true }), model('base', { recommended: true }), model('small')],
  downloading: null,
  downloadError: null,
  ...o,
}) as Stt

const onOpenChange = vi.fn()
const renderDialog = (stt: Stt) => render(<SpeechModelsDialog trigger={<button type="button">Manage</button>} open onOpenChange={onOpenChange} stt={stt} />)
const dialog = () => screen.getByRole('dialog', { name: 'Speech recognition models' })

beforeEach(() => {
  vi.clearAllMocks()
})

describe('SpeechModelsDialog', () => {
  it('says what the models are and that the voice stays on this machine', () => {
    renderDialog(catalog())
    expect(within(dialog()).getByText(/your voice is not sent anywhere/)).toBeTruthy()
  })

  it('lists every model with its size and note, says English-only for a file of the user\'s own, with badges', () => {
    renderDialog(catalog({
      models: [
        model('tiny', { installed: true, multilingual: false, note: 'English, and nothing else.' }),
        model('base', { recommended: true }),
        model('mine.bin', { installed: true, custom: true, multilingual: false, sizeBytes: 1.5 * 1024 ** 3, note: '' }),
      ],
    }))
    expect(within(dialog()).getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByText('100 MB · English, and nothing else.')).toBeTruthy()
    expect(screen.getByText('100 MB · fast')).toBeTruthy()
    expect(screen.getByText('1.5 GB · English only')).toBeTruthy()
    expect(screen.getByText('Recommended')).toBeTruthy()
    expect(screen.getByText('Your file')).toBeTruthy()
  })

  it('downloads a model when nothing else is downloading', async () => {
    renderDialog(catalog())
    await userEvent.click(screen.getByRole('button', { name: 'Download BASE' }))
    expect(mutations.downloadModel.mutate).toHaveBeenCalledWith('base', expect.anything())
  })

  it('disables the other Download buttons while one downloads, shows its progress, and cancels it', async () => {
    renderDialog(catalog({ downloading: { model: 'base', phase: 'downloading', pct: 0.5 } }))
    expect((screen.getByRole('button', { name: 'Download SMALL' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByRole('button', { name: 'Download BASE' })).toBeNull()
    expect(screen.getByText('50%')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel downloading BASE' }))
    expect(mutations.cancelDownload.mutate).toHaveBeenCalledWith('base', expect.anything())
  })

  it('deletes an installed model', async () => {
    renderDialog(catalog())
    await userEvent.click(screen.getByRole('button', { name: 'Delete TINY' }))
    expect(mutations.deleteModel.mutate).toHaveBeenCalledWith('tiny', expect.anything())
  })

  it('shows a download error under its own row only', () => {
    renderDialog(catalog({ downloadError: { model: 'base', message: 'Checksum mismatch' } }))
    const withError = screen.getAllByRole('listitem').filter((r) => within(r).queryByText('Checksum mismatch'))
    expect(withError).toHaveLength(1)
    expect(within(withError[0]).getByText('BASE')).toBeTruthy()
  })

  it('asks to close on Esc', async () => {
    renderDialog(catalog())
    await userEvent.keyboard('{Escape}')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
