// The quant picker preselected the largest GGUF that fits. In a repo where only a speculative-decoding companion (a draft
// model or an MTP head) fits the GPU, that was the companion: a small file that cannot chat on its own.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HfRepoContent } from './HfRepoDialog'
import type { HfRepoDetail, HfRepoFile } from '../../lib/types'

const state = { detail: {} as HfRepoDetail }

vi.mock('../../lib/queries', () => ({
  useHfRepo: () => ({ data: state.detail }),
  useSysInfo: () => ({ data: { gpus: [{ name: 'GPU', vramMb: 8192 }] } }),
  useStatus: () => ({ data: { engine: { kind: 'llamacpp' } } }),
  useDownloadMutations: () => ({ enqueue: { mutate: vi.fn(), isPending: false, error: null } }),
  useModelActions: () => ({ load: { mutate: vi.fn(), isPending: false } }),
  useSettings: () => ({ query: { data: { hfTokenSet: false } } }),
}))

vi.mock('../../lib/link-queries', () => ({
  useLinks: () => ({ data: [] }),
  useRemoteDownloadActions: () => ({ start: { mutate: vi.fn(), isPending: false } }),
}))

vi.mock('../../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api')>()),
  track: vi.fn(),
}))

const file = (name: string, quant: string, sizeBytes: number): HfRepoFile =>
  ({ name, quant, sizeBytes, parts: 1, mmproj: false, url: '' })

const DRAFT = file('draft-Qwen3.6-27B-Q8_0.gguf', 'Q8_0', 2e9)
const MODEL_Q4 = file('Qwen3.6-27B-Q4_K_M.gguf', 'Q4_K_M', 17e9)
const MODEL_Q6 = file('Qwen3.6-27B-Q6_K.gguf', 'Q6_K', 23e9)

const NOT_CHAT = 'Not a chat model'
const picker = () => screen.getByRole('button', { name: /GB|Select a quant/ })
const downloadButton = () => screen.getByRole('button', { name: 'Download' })

function showRepo(files: HfRepoFile[], preselectFile?: string) {
  state.detail = { repo: 'owner/model', gated: false, license: 'apache-2.0', downloads: 0, likes: 0, card: '', files }
  render(<HfRepoContent repo="owner/model" onClose={vi.fn()} preselectFile={preselectFile} />)
}

beforeEach(() => { state.detail = {} as HfRepoDetail })

describe('HfRepoContent — speculative-decoding companions', () => {
  it('preselects the model, not the only file that fits, when that file is a companion', () => {
    showRepo([DRAFT, MODEL_Q4, MODEL_Q6])
    expect(picker()).toHaveTextContent('Q4_K_M')
  })

  it('lists the companion as not a chat model and still lets the user pick it', async () => {
    showRepo([DRAFT, MODEL_Q4])
    await userEvent.click(picker())
    expect(within(screen.getByRole('menuitem', { name: /Q4_K_M/ })).queryByText(NOT_CHAT)).toBeNull()
    const companion = screen.getByRole('menuitem', { name: /Q8_0/ })
    expect(within(companion).getByText(NOT_CHAT)).toBeInTheDocument()
    await userEvent.click(companion)
    expect(picker()).toHaveTextContent('Q8_0')
    expect(within(picker()).getByText(NOT_CHAT)).toBeInTheDocument()
    expect(downloadButton()).toBeEnabled()
  })

  it('preselects nothing in a repo that holds only companions', () => {
    showRepo([DRAFT])
    expect(picker()).toHaveTextContent('Select a quant…')
    expect(downloadButton()).toBeDisabled()
  })

  it('keeps a companion the user chose one screen earlier', () => {
    showRepo([DRAFT, MODEL_Q4], DRAFT.name)
    expect(picker()).toHaveTextContent('Q8_0')
  })
})
