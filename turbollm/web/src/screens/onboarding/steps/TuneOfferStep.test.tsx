import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import TuneOfferStep from './TuneOfferStep'
import type { OnboardingCtx } from '../../../lib/onboarding/types'
import type { Status } from '../../../lib/types'

// Component-level coverage for the "Run auto-tuner did nothing" bug (#5 this session) and
// its "your model is ready" reload-before-Continue fix — both depend on ENGINE STATE
// TRANSITIONS the CPU-only Docker E2E harness structurally cannot produce (T0 hardware
// never even renders this step — see registry.test.ts). Mocked, controllable status here
// instead of a real daemon round trip.

const statusMock = vi.hoisted(() => ({ data: undefined as Partial<Status> | undefined }))
const startBenchMock = vi.hoisted(() => vi.fn().mockResolvedValue({ accepted: true }))
const stopEngineMock = vi.hoisted(() => vi.fn().mockResolvedValue({ ok: true }))
const loadModelMock = vi.hoisted(() => vi.fn().mockResolvedValue({ ok: true }))
const trackMock = vi.hoisted(() => vi.fn())

const patchCtxMock = vi.hoisted(() => vi.fn())

vi.mock('../../../lib/queries', () => ({ useStatus: () => statusMock }))
vi.mock('../../../lib/onboarding/useOnboardingMachine', () => ({
  useOnboardingMachine: () => ({ patchCtx: patchCtxMock }),
}))
vi.mock('../../../lib/api', () => ({
  getStatus: () => Promise.resolve(statusMock.data),
  startBench: startBenchMock,
  stopEngine: stopEngineMock,
  loadModel: loadModelMock,
  track: trackMock,
}))

const baseCtx: OnboardingCtx = {
  profile: 'developer',
  downloadDone: true,
  isT0: false,
  recommendationKind: 'entry',
  expectedModelKey: null,
  expectedDownloadId: null,
  loadCompletedOnce: true,
}

function statusWith(engineState: Status['engine']['state'], extra: Partial<Status> = {}): Partial<Status> {
  return {
    engine: { id: 'e1', name: 'stub', state: engineState } as Status['engine'],
    model: engineState === 'running' ? ({ key: 'model-a' } as Status['model']) : null,
    bench: { running: false } as Status['bench'],
    ...extra,
  }
}

/** The step over a context that takes its patches, as the wizard's machine does. */
function Step({ onContinue }: { onContinue: () => void }) {
  const [ctx, setCtx] = useState(baseCtx)
  patchCtxMock.mockImplementation((patch: Partial<OnboardingCtx>) => setCtx((c) => ({ ...c, ...patch })))
  return <TuneOfferStep onContinue={onContinue} onSkip={vi.fn()} ctx={ctx} />
}

function renderStep() {
  const onContinue = vi.fn()
  const utils = render(<Step onContinue={onContinue} />)
  return { onContinue, ...utils }
}

// The daemon keeps the last sweep's outcome, whatever started it and for whichever model.
describe('TuneOfferStep: the outcome of a sweep', () => {
  const failed = (modelKey: string) => ({ running: false, done: true, modelKey, error: "This model doesn't fit" }) as Status['bench']
  const succeeded = (modelKey: string) => ({ running: false, done: true, modelKey, result: {} }) as Status['bench']

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it.each([
    ['failure', failed('model-old')],
    ['result', succeeded('model-old')],
    ['failure for this model, from before the wizard', failed('model-a')],
  ])('does not show an earlier sweep\'s %s, and still offers a run', (_name, bench) => {
    statusMock.data = statusWith('running', { bench })
    renderStep()
    expect(screen.queryByText(/doesn't fit|Auto-tune finished/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Run auto-tuner/ })).toBeEnabled()
  })

  it('drops the last failure as soon as Run is clicked again', async () => {
    statusMock.data = statusWith('running', { bench: failed('model-a') })
    renderStep()
    await userEvent.click(screen.getByRole('button', { name: /Run auto-tuner/ }))
    expect(screen.getByText('Stopping the current model…')).toBeInTheDocument()
    expect(screen.queryByText(/doesn't fit/)).not.toBeInTheDocument()
  })

  it.each([
    [failed('model-a'), /doesn't fit/],
    [succeeded('model-a'), /Auto-tune finished/],
  ])('shows how the sweep started here ended', async (bench, shown) => {
    statusMock.data = statusWith('running')
    const { rerender } = renderStep()
    await userEvent.click(screen.getByRole('button', { name: /Run auto-tuner/ }))
    statusMock.data = statusWith('stopped')
    rerender(<Step onContinue={vi.fn()} />)
    await waitFor(() => expect(startBenchMock).toHaveBeenCalled())
    statusMock.data = statusWith('stopped', { bench })
    rerender(<Step onContinue={vi.fn()} />)
    expect(screen.getByText(shown)).toBeInTheDocument()
  })
})

describe('TuneOfferStep — stop-then-bench sequencing (no more silent 409)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('a loaded/running engine is stopped FIRST, not started directly — the real bug: bare startBench() 409s while a model is loaded', async () => {
    statusMock.data = statusWith('running')
    const user = userEvent.setup()
    renderStep()
    await user.click(screen.getByRole('button', { name: /Run auto-tuner/ }))
    expect(stopEngineMock).toHaveBeenCalledTimes(1)
    expect(startBenchMock).not.toHaveBeenCalled()
  })

  it('starts the sweep once the engine actually reports stopped, using the model key captured before the stop', async () => {
    statusMock.data = statusWith('running')
    const user = userEvent.setup()
    const { rerender } = renderStep()
    await user.click(screen.getByRole('button', { name: /Run auto-tuner/ }))
    expect(screen.getByText('Stopping the current model…')).toBeInTheDocument()

    // The engine reports stopped on a later poll — status.model also clears, matching
    // what a real stop does.
    statusMock.data = statusWith('stopped')
    rerender(<Step onContinue={vi.fn()} />)

    await waitFor(() => expect(startBenchMock).toHaveBeenCalledWith('model-a'))
  })

  // The shell reads this when the user leaves by Skip or Back, after the step itself is gone.
  it('keeps the tuned model, and whether it is still stopping, in the wizard\'s context', async () => {
    statusMock.data = statusWith('running')
    const { rerender } = renderStep()
    await userEvent.click(screen.getByRole('button', { name: /Run auto-tuner/ }))
    const stopping: Partial<OnboardingCtx> = { tune: { modelKey: 'model-a', stopping: true }, tuneAccepted: true }
    expect(patchCtxMock).toHaveBeenLastCalledWith(stopping)
    statusMock.data = statusWith('stopped')
    rerender(<Step onContinue={vi.fn()} />)
    await waitFor(() => expect(patchCtxMock).toHaveBeenLastCalledWith({ tune: { modelKey: 'model-a', stopping: false }, tuneAccepted: true }))
  })

  it('has no model to give back when stopping it failed', async () => {
    stopEngineMock.mockRejectedValueOnce(new Error('engine busy'))
    statusMock.data = statusWith('running')
    renderStep()
    await userEvent.click(screen.getByRole('button', { name: /Run auto-tuner/ }))
    await screen.findByText('engine busy')
    expect(patchCtxMock.mock.lastCall![0]).toStrictEqual({ tune: undefined })
  })

  it('an already-stopped engine starts the sweep directly — no pointless stop call', async () => {
    statusMock.data = { ...statusWith('stopped'), model: { key: 'model-b' } as Status['model'] }
    const user = userEvent.setup()
    renderStep()
    await user.click(screen.getByRole('button', { name: /Run auto-tuner/ }))
    expect(startBenchMock).toHaveBeenCalledWith('model-b')
    expect(stopEngineMock).not.toHaveBeenCalled()
  })

  it('a stopEngine failure surfaces a real error and un-sticks the button, instead of hanging on "Stopping…" forever', async () => {
    stopEngineMock.mockRejectedValueOnce(new Error('engine busy'))
    statusMock.data = statusWith('running')
    const user = userEvent.setup()
    renderStep()
    await user.click(screen.getByRole('button', { name: /Run auto-tuner/ }))
    await waitFor(() => expect(screen.getByText('engine busy')).toBeInTheDocument())
    expect(screen.getByRole('button', { name: /Run auto-tuner/ })).toBeEnabled()
  })

  it('Continue reloads the model before advancing when bench left the engine stopped — Payoff\'s "your model is ready" premise', async () => {
    // Simulates having already run a sweep: engine is stopped, no model loaded, but the
    // wizard's context holds the pre-sweep key from when Run was clicked.
    statusMock.data = statusWith('running')
    const user = userEvent.setup()
    const { rerender } = renderStep()
    await user.click(screen.getByRole('button', { name: /Run auto-tuner/ }))
    statusMock.data = statusWith('stopped')
    rerender(<Step onContinue={vi.fn()} />)
    await waitFor(() => expect(startBenchMock).toHaveBeenCalled())

    // Bench finishes — still stopped, still no model — then the user clicks Continue.
    statusMock.data = { ...statusWith('stopped'), bench: { running: false, done: true } as Status['bench'] }
    const onContinue = vi.fn()
    rerender(<Step onContinue={onContinue} />)

    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(loadModelMock).toHaveBeenCalledWith('model-a'))
    expect(onContinue).toHaveBeenCalledTimes(1)
  })

  it('Continue skips the reload and just advances when the model is still loaded (e.g. the user never ran a sweep)', async () => {
    statusMock.data = statusWith('running')
    const user = userEvent.setup()
    const { onContinue } = renderStep()
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(loadModelMock).not.toHaveBeenCalled()
    expect(onContinue).toHaveBeenCalledTimes(1)
  })
})
