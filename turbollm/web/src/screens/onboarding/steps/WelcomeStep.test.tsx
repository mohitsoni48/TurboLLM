// QA F-5c: the Welcome step read "Ready — llama.cpp is installed" on a phone whose default engine is LiteRT-LM. It names
// the engine that is active, by the same label the Engines screen's selector shows.
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import WelcomeStep from './WelcomeStep'
import type { OnboardingCtx } from '../../../lib/onboarding/types'
import type { Engine } from '../../../lib/types'

const enginesState = vi.hoisted(() => ({ engines: [] as unknown[], activeEngineId: '' }))
const provision = vi.hoisted(() => ({ phase: 'done' }))
const installBackend = vi.hoisted(() => vi.fn())

vi.mock('../../../lib/queries', () => ({
  useStatus: () => ({ data: { engineProvision: { active: false, phase: provision.phase } } }),
  useEngineBackends: () => ({ data: { gpus: [], seedBackend: 'cuda' }, isFetching: false }),
  useBackendInstall: () => ({ backend: { mutate: installBackend, isPending: false } }),
  useEngines: () => ({ data: { engines: enginesState.engines, activeEngineId: enginesState.activeEngineId } }),
}))

vi.mock('../../../lib/api', async (original) => ({ ...(await original<typeof import('../../../lib/api')>()), track: vi.fn() }))

beforeEach(() => { provision.phase = 'done' })

const ctx: OnboardingCtx = {
  profile: 'casual',
  downloadDone: false,
  isT0: false,
  recommendationKind: 'entry',
  expectedModelKey: null,
  expectedDownloadId: null,
  loadCompletedOnce: false,
}

const row = (over: Partial<Engine> & { id: string; name: string }): Engine =>
  ({ binPath: '', version: '', capabilities: { kvTypes: [], flags: [] }, ...over })
const SDK_LITERT = row({
  id: 'lit', name: 'LiteRT-LM', kind: 'turbollm-sdk',
  sdkEngine: { id: 'litert-lm', kind: 'litert-lm', formats: ['litertlm'], backends: ['gpu', 'cpu'] },
})
const CUDA_LLAMA = row({ id: 'cuda', name: 'llama.cpp', kind: 'llama-server', binPath: '/x/engines/llama.cpp-b9736-cuda/llama-server' })

function renderWith(engines: Engine[], activeEngineId: string) {
  enginesState.engines = engines
  enginesState.activeEngineId = activeEngineId
  render(<WelcomeStep onContinue={vi.fn()} onSkip={vi.fn()} ctx={ctx} />)
}

describe('WelcomeStep engine readiness', () => {
  it('names LiteRT-LM when it is the active engine', () => {
    renderWith([SDK_LITERT], SDK_LITERT.id)
    expect(screen.getByText('Ready — LiteRT-LM is installed')).toBeTruthy()
    expect(screen.queryByText(/llama\.cpp/)).toBeNull()
  })

  it('names the active llama.cpp build on a desktop', () => {
    renderWith([CUDA_LLAMA], CUDA_LLAMA.id)
    expect(screen.getByText('Ready — llama.cpp (CUDA) is installed')).toBeTruthy()
  })

  it('reads as before while no engine is active yet', () => {
    renderWith([], '')
    expect(screen.getByText('Ready — llama.cpp is installed')).toBeTruthy()
  })

  it('after a declined download, says that no engine is installed and offers one', async () => {
    provision.phase = 'declined'
    renderWith([], '')
    expect(screen.getByText(/No engine is installed yet/)).toBeTruthy()
    expect(screen.queryByText(/hit a problem|Ready/)).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Install engine' }))

    expect(installBackend.mock.calls[0][0]).toBe('cuda')
  })

  it('names an engine added after the declined download', () => {
    provision.phase = 'declined'
    renderWith([CUDA_LLAMA], CUDA_LLAMA.id)
    expect(screen.getByText('Ready — llama.cpp (CUDA) is installed')).toBeTruthy()
  })
})
