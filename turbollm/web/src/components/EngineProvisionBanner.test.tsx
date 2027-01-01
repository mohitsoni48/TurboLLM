// The Laya engine (ADR-044-style pip provision) shows through this same banner while it
// installs — mirrors the 'rapid-mlx' case, which already has its own friendly label here.
import { render as renderBare, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactElement } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { beforeEach, describe, it, expect, vi } from 'vitest'
import { EngineProvisionBanner } from './EngineProvisionBanner'
import type { Status } from '../lib/types'

const { install, backends, engines, onboarding, trackSpy, toastError } = vi.hoisted(() => {
  const idle = () => ({ mutate: vi.fn(), isPending: false })
  return {
    install: {
      cancel: idle(), backend: idle(), vllm: idle(), oneCatVllm: idle(), sglang: idle(), litertLm: idle(), mlx: idle(),
      rapidMlx: idle(), mlxVlm: idle(), laya: idle(), turboquant: idle(), strata: idle(), 'moshi-cpp': idle(),
      koboldcpp: idle(), llamafile: idle(),
    },
    backends: {
      data: undefined as { recommended: string; seedBackend: string } | undefined, isFetching: false, refetch: vi.fn(),
    },
    engines: { data: { engines: [] as unknown[] } },
    onboarding: { data: undefined as { status: string; everLoadedModel: boolean } | undefined },
    trackSpy: vi.fn(),
    toastError: vi.fn(),
  }
})

vi.mock('../lib/queries', () => ({
  useBackendInstall: () => install,
  useEngineBackends: () => backends,
  useEngines: () => engines,
}))
vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  track: trackSpy,
}))
vi.mock('../lib/onboarding-queries', () => ({ useOnboardingState: () => onboarding }))
vi.mock('./ui/sonner', () => ({ toast: { error: toastError } }))

beforeEach(() => {
  for (const mutation of Object.values(install)) mutation.mutate.mockReset()
  backends.data = { recommended: 'cuda', seedBackend: 'cuda' }
  backends.refetch.mockReset()
  onboarding.data = undefined
  engines.data = { engines: [] }
  trackSpy.mockClear()
  toastError.mockClear()
})

const render = (ui: ReactElement) => renderBare(ui, { wrapper: MemoryRouter })

function statusWith(backend: string, phase: 'downloading' | 'extracting' = 'downloading'): Status {
  return {
    engineProvision: { active: true, phase, backend, pct: 0.5, error: null },
  } as unknown as Status
}

describe('EngineProvisionBanner — Laya', () => {
  it('labels a Laya install "Laya engine", same as the rapid-mlx case', () => {
    render(<EngineProvisionBanner status={statusWith('laya')} />)
    expect(screen.getByText('Downloading Laya engine…')).toBeTruthy()
  })

  it('labels a release install "engine from a GitHub release"', () => {
    render(<EngineProvisionBanner status={statusWith('github-release')} />)
    expect(screen.getByText('Downloading engine from a GitHub release…')).toBeTruthy()
  })

  it('labels a Laya extract phase the same way', () => {
    render(<EngineProvisionBanner status={statusWith('laya', 'extracting')} />)
    expect(screen.getByText('Installing Laya engine…')).toBeTruthy()
  })
})

describe('EngineProvisionBanner — a dismissed failure', () => {
  const failed = (backend: string, error: string, startedAt?: number) =>
    ({ engineProvision: { active: false, phase: 'error', backend, pct: 0, error, startedAt } }) as unknown as Status

  it('stays dismissed, but a later, different failure still shows', async () => {
    const view = render(<EngineProvisionBanner status={failed('vllm', 'Could not install vLLM: pip failed')} />)
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    view.rerender(<EngineProvisionBanner status={failed('vllm', 'Could not install vLLM: pip failed')} />)
    expect(screen.queryByText(/pip failed/)).toBeNull()

    view.rerender(<EngineProvisionBanner status={statusWith('mlx')} />)
    view.rerender(<EngineProvisionBanner status={failed('mlx', 'Could not install MLX: boom')} />)
    expect(screen.getByText('Could not install MLX: boom')).toBeTruthy()
  })

  it('shows again when a retry fails the same way', async () => {
    const view = render(<EngineProvisionBanner status={failed('vllm', 'Could not install vLLM: pip failed')} />)
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    view.rerender(<EngineProvisionBanner status={statusWith('vllm')} />)
    view.rerender(<EngineProvisionBanner status={failed('vllm', 'Could not install vLLM: pip failed')} />)
    expect(screen.getByText('Could not install vLLM: pip failed')).toBeTruthy()
  })

  // /status is polled every 2 s, and a retry can fail faster than that (offline, a pip index refused): no poll saw it
  // running, so only the run's start time tells its failure from the dismissed one.
  it('shows again when a retry fails the same way before a status poll sees it running', async () => {
    const view = render(<EngineProvisionBanner status={failed('vllm', 'Could not install vLLM: pip failed', 1000)} />)
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    view.rerender(<EngineProvisionBanner status={failed('vllm', 'Could not install vLLM: pip failed', 1000)} />)
    expect(screen.queryByText(/pip failed/)).toBeNull()
    view.rerender(<EngineProvisionBanner status={failed('vllm', 'Could not install vLLM: pip failed', 5000)} />)
    expect(screen.getByText('Could not install vLLM: pip failed')).toBeTruthy()
  })
})

describe('EngineProvisionBanner — after a failure', () => {
  const failed = (backend: string, runKind?: string) =>
    ({ engineProvision: { active: false, phase: 'error', backend, pct: 0, error: 'boom', startedAt: 1, runKind } }) as unknown as Status
  const retry = () => screen.queryByRole('button', { name: 'Retry' })
  const openEngines = () => screen.queryByRole('button', { name: 'Open Engines' })

  it.each([
    ['vllm', 'vllm'], ['1cat-vllm', 'oneCatVllm'], ['sglang', 'sglang'], ['litert-lm', 'litertLm'], ['mlx', 'mlx'],
    ['rapid-mlx', 'rapidMlx'], ['mlx-vlm', 'mlxVlm'], ['laya', 'laya'], ['turboquant', 'turboquant'], ['strata', 'strata'],
    ['koboldcpp', 'koboldcpp'], ['llamafile', 'llamafile'],
  ] as const)('retries a failed %s install with its own install', async (backend, mutation) => {
    render(<EngineProvisionBanner status={failed(backend, 'install')} />)
    expect(openEngines()).toBeNull()
    await userEvent.click(retry()!)
    expect(install[mutation].mutate).toHaveBeenCalledTimes(1)
    expect(trackSpy).toHaveBeenCalledWith('engines', 'install_engine')
  })

  it('retries a failed llama.cpp install with the backend that failed', async () => {
    render(<EngineProvisionBanner status={failed('vulkan', 'install')} />)
    await userEvent.click(retry()!)
    expect(install.backend.mutate.mock.calls[0][0]).toBe('vulkan')
  })

  it('retries a failed first-run seed with what the seed tries first, not the last fallback it failed on', async () => {
    backends.data = { recommended: 'cuda', seedBackend: 'rocm' }
    render(<EngineProvisionBanner status={failed('cpu', 'seed')} />)
    await userEvent.click(retry()!)
    expect(install.backend.mutate.mock.calls[0][0]).toBe('rocm')
  })

  it('asks again, on the click, for a seed backend it could not read', async () => {
    backends.data = undefined
    backends.refetch.mockResolvedValue({ data: { recommended: 'cuda', seedBackend: 'cuda' } })
    render(<EngineProvisionBanner status={failed('cpu', 'seed')} />)
    await userEvent.click(retry()!)
    await waitFor(() => expect(install.backend.mutate.mock.calls[0]?.[0]).toBe('cuda'))
  })

  it('keeps Retry and says why when that fails too', async () => {
    backends.data = undefined
    backends.refetch.mockResolvedValue({ data: undefined, error: new Error('Daemon restarting.') })
    render(<EngineProvisionBanner status={failed('cpu', 'seed')} />)
    await userEvent.click(retry()!)
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Daemon restarting.'))
    expect(install.backend.mutate).not.toHaveBeenCalled()
    expect(retry()).toBeEnabled()
  })

  // A build that fails its probe on this host fails every retry: the Engines screen offers the other backends.
  it('offers Open Engines beside a seed\'s Retry', () => {
    render(<EngineProvisionBanner status={failed('cpu', 'seed')} />)
    expect(retry()).toBeTruthy()
    expect(openEngines()).toBeTruthy()
  })

  it('offers no Open Engines on the Engines screen itself', () => {
    renderBare(
      <MemoryRouter initialEntries={['/engines']}><EngineProvisionBanner status={failed('cuda', 'update')} /></MemoryRouter>,
    )
    expect(screen.getByText('boom')).toBeTruthy()
    expect(openEngines()).toBeNull()
  })

  it.each([
    ['is pending on an install that never loaded a model', { status: 'pending', everLoadedModel: false }, false],
    ['is pending on an install that has loaded one', { status: 'pending', everLoadedModel: true }, true],
    ['is over', { status: 'skipped', everLoadedModel: false }, true],
  ])('offers Open Engines only where the link is not redirected to the wizard: first run %s', (_when, state, offered) => {
    onboarding.data = state
    render(<EngineProvisionBanner status={failed('cpu', 'seed')} />)
    expect(retry()).toBeTruthy()
    expect(openEngines() !== null).toBe(offered)
  })

  it.each([
    ['an update', 'cuda', 'update'],
    ['a pip engine update', 'vllm', 'update'],
    ['a run of a kind it does not know', 'cuda', undefined],
    ['a GitHub release install, whose repo and asset the status does not carry', 'github-release', 'install'],
    ['a moshi.cpp install, whose licence is accepted on the Engines screen', 'moshi-cpp', 'install'],
  ])('links to Engines instead of retrying %s', async (_what, backend, runKind) => {
    const Path = () => <p>{useLocation().pathname}</p>
    render(<><EngineProvisionBanner status={failed(backend, runKind)} /><Path /></>)
    expect(retry()).toBeNull()
    await userEvent.click(openEngines()!)
    expect(screen.getByText('/engines')).toBeTruthy()
    expect(trackSpy).toHaveBeenCalledWith('engines', 'open_engines_from_error_banner')
  })

  it('says why when the daemon refuses the retry', async () => {
    install.vllm.mutate.mockImplementation((_v, o) => o.onError(new Error('An engine is being built.')))
    render(<EngineProvisionBanner status={failed('vllm', 'install')} />)
    await userEvent.click(retry()!)
    expect(toastError).toHaveBeenCalledWith('An engine is being built.')
  })
})

describe('EngineProvisionBanner — Cancel', () => {
  const running = (cancellable?: boolean) =>
    ({ engineProvision: { active: true, phase: 'downloading', backend: 'vllm', pct: 0.5, error: null, cancellable } }) as unknown as Status

  it('offers Cancel only when the daemon can stop the run', () => {
    // The first-run seed and the uv/pip installs take no abort signal: the cancel endpoint answers
    // {ok:false} for them, so a Cancel button there silently did nothing.
    const view = render(<EngineProvisionBanner status={running(false)} />)
    expect(screen.queryByRole('button', { name: /Cancel/ })).toBeNull()
    view.rerender(<EngineProvisionBanner status={running(true)} />)
    expect(screen.getByRole('button', { name: /Cancel/ })).toBeTruthy()
  })
})

describe('EngineProvisionBanner: the user declined the first engine', () => {
  const declined = {
    engineProvision: { active: false, phase: 'declined', backend: '', pct: 0, error: null },
  } as unknown as Status

  it('says calmly that none is installed, and installs the one for this hardware', async () => {
    backends.data = { recommended: 'cuda', seedBackend: 'vulkan' }
    render(<EngineProvisionBanner status={declined} />)
    expect(screen.getByText('No engine is installed yet. TurboLLM needs one to run a model.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Install engine' }))

    expect(install.backend.mutate.mock.calls[0][0]).toBe('vulkan')
  })

  it('is gone once dismissed, or once any engine is there', async () => {
    const { unmount } = render(<EngineProvisionBanner status={declined} />)
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText(/No engine is installed yet/)).toBeNull()
    unmount()

    engines.data = { engines: [{ id: 'mine' }] }
    render(<EngineProvisionBanner status={declined} />)
    expect(screen.queryByText(/No engine is installed yet/)).toBeNull()
  })
})
