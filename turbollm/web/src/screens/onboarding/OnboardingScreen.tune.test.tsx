// An auto-tune sweep always ends with the engine stopped, and starting one stops the user's model first. Continue
// reloaded it only when no model was loaded at that moment (ADR-350); every other way off the step left none running:
// Continue while a sweep candidate was loaded, Skip after a sweep, and any way out while the model was still stopping.
// Whoever leaves gets the model back with exactly one load: a second one stops the model that just became ready.
// Runs the REAL shell, state machine, Load step and tune step against a small stand-in for the daemon.
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useSyncExternalStore } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OnboardingScreen } from './OnboardingScreen'
import type { Status } from '../../lib/types'

const { daemon, library, trackSpy } = vi.hoisted(() => {
  type View = {
    engineState: string
    modelKey: string | null
    lastLoaded: string
    bench: { running: boolean; modelKey?: string; done?: boolean; step?: string; result?: object; error?: string }
  }
  const listeners = new Set<() => void>()
  const toStatus = (v: View) => ({
    engine: { state: v.engineState },
    model: v.modelKey ? { key: v.modelKey } : null,
    lastLoaded: { modelKey: v.lastLoaded, engineId: 'e1' },
    bench: v.bench,
  }) as unknown as Status
  const daemon = {
    now: {} as View,
    polled: undefined as Status | undefined,
    loads: [] as string[],
    sweeps: [] as string[],
    loadError: null as Error | null,
    /** Resolves once the sweep a load cancelled is torn down; the daemon answers the load only then. */
    sweepTornDown: Promise.resolve(),
    status: () => toStatus(daemon.now),
    /** What the page sees: its next status poll. */
    poll: () => { daemon.polled = daemon.status(); for (const l of listeners) l() },
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } },
    set: (next: Partial<View>) => { Object.assign(daemon.now, next) },
  }
  return { daemon, library: { downloads: [] as unknown[], models: [] as unknown[] }, trackSpy: vi.fn() }
})

vi.mock('../../lib/queries', () => ({
  useStatus: () => ({ data: useSyncExternalStore(daemon.subscribe, () => daemon.polled), isSuccess: true }),
  useDownloads: () => ({ data: { downloads: library.downloads }, isSuccess: true, dataUpdatedAt: 0 }),
  useModels: () => ({ data: { models: library.models } }),
  useDownloadMutations: () => ({ resume: { mutate: vi.fn(), isPending: false } }),
  useEngines: () => ({ data: undefined }),
  activeEngineOf: () => undefined,
}))
vi.mock('../../lib/onboarding-queries', () => ({
  useOnboardingState: () => ({ isSuccess: true, data: { status: 'pending', profile: 'developer' } }),
  useSetOnboardingState: () => ({ mutate: vi.fn(), mutateAsync: async () => undefined }),
  useOnboardingRecommendation: () => ({ data: undefined }),
}))
vi.mock('../../lib/api', () => ({
  track: trackSpy,
  trackRecovery: vi.fn(),
  trackRecoveryText: vi.fn(),
  getStatus: async () => daemon.status(),
  stopEngine: async () => { daemon.set({ engineState: 'stopping', modelKey: null }); return { ok: true } },
  startBench: async (key: string) => {
    daemon.sweeps.push(key)
    daemon.set({ bench: { running: true, step: 'Trying a candidate…' } })
    return { accepted: true }
  },
  loadModel: async (key: string) => {
    daemon.loads.push(key)
    if (daemon.loadError) throw daemon.loadError
    await daemon.sweepTornDown
    daemon.set({ engineState: 'starting', modelKey: key, lastLoaded: key, bench: { ...daemon.now.bench, running: false } })
    return { ok: true }
  },
}))
vi.mock('./steps/WelcomeStep', () => ({ default: () => null }))
vi.mock('./steps/ProfileStep', () => ({ default: () => null }))
vi.mock('./steps/ModelStep', () => ({ default: () => null }))
vi.mock('./steps/PersonalizeStep', () => ({ default: () => null }))
vi.mock('./steps/ProfileExtraStep', () => ({ default: () => null }))
vi.mock('./steps/PayoffStep', () => ({ default: () => <p>Payoff</p> }))

const STEP_KEY = 'tllm.onboarding.currentStepId'
const DOWNLOAD_KEY = 'tllm.onboarding.expectedDownloadId'
const CANCEL_COPY = /Continue stops auto-tune and loads your model again/

const poll = () => act(async () => { daemon.poll() })
const press = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }))
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 20)) })
const atPayoff = () => waitFor(() => expect(screen.getByText('Payoff')).toBeInTheDocument())
const atTuneStep = () => waitFor(() => expect(screen.getByText(/Auto-tune can find faster settings/)).toBeInTheDocument())

/** The model came from "Download this" in the wizard, so the Load step finds and loads it by itself. */
function modelDownloadedInTheWizard() {
  localStorage.setItem(DOWNLOAD_KEY, 'dl-1')
  library.downloads = [{ id: 'dl-1', status: 'done', dest: '/models/a.gguf', createdAt: '2026-12-01', received: 1, total: 1, error: null }]
  library.models = [{ key: 'model-a', name: 'a.gguf', path: '/models/a.gguf' }]
}

/** Opens the wizard on the Load step; the model then comes up, which moves it on to the tune step as in a real run. */
async function openTuneStep() {
  localStorage.setItem(STEP_KEY, 'load')
  daemon.set({ engineState: 'stopped', modelKey: null })
  daemon.poll()
  render(<MemoryRouter initialEntries={['/onboarding']}><OnboardingScreen /></MemoryRouter>)
  await settle()
  daemon.set({ engineState: 'running', modelKey: 'model-a' })
  await poll()
  await atTuneStep()
  daemon.loads.length = 0
}

/** Run was clicked and the user's model is still stopping: no sweep exists yet. */
async function startStopping() {
  await openTuneStep()
  await press(/Run auto-tuner/)
  await poll()
  expect(screen.getByText('Stopping the current model…')).toBeInTheDocument()
}

/** A sweep is running with one of its candidates loaded, which is the user's own model under other settings. */
async function startSweeping() {
  await startStopping()
  daemon.set({ engineState: 'stopped' })
  await poll()
  await waitFor(() => expect(daemon.sweeps).toEqual(['model-a']))
  daemon.set({ engineState: 'running', modelKey: 'model-a' })
  await poll()
}

async function finishSweep() {
  daemon.set({ engineState: 'stopped', modelKey: null, bench: { running: false, modelKey: 'model-a', done: true, result: {} } })
  await poll()
}

beforeEach(() => {
  localStorage.removeItem(STEP_KEY)
  localStorage.removeItem(DOWNLOAD_KEY)
  library.downloads = []
  library.models = []
  daemon.now = { engineState: 'running', modelKey: 'model-a', lastLoaded: 'model-a', bench: { running: false } }
  daemon.loads.length = 0
  daemon.sweeps.length = 0
  daemon.loadError = null
  daemon.sweepTornDown = Promise.resolve()
  trackSpy.mockClear()
})

describe.each([
  ['downloaded in the wizard', modelDownloadedInTheWizard],
  ['already on disk', () => {}],
])('leaving the auto-tune step with a model %s', (_source, arrangeModel) => {
  beforeEach(arrangeModel)

  it.each(['Continue', 'Skip onboarding', '← Back'])('%s while the model is still stopping loads it once and starts no sweep', async (exit) => {
    await startStopping()
    await press(exit)
    await settle()
    daemon.set({ engineState: 'stopped' })
    await poll()
    await settle()
    expect(daemon.loads).toEqual(['model-a'])
    expect(daemon.sweeps).toEqual([])
  })

  it.each(['Continue', 'Skip onboarding', '← Back'])('%s during a sweep loads the model once, which cancels the sweep', async (exit) => {
    await startSweeping()
    await press(exit)
    await settle()
    await poll()
    await settle()
    expect(daemon.loads).toEqual(['model-a'])
  })

  it.each([
    ['Continue', 'Skip onboarding'],
    ['← Back', 'Skip onboarding'],
    ['Continue', '← Back'],
  ])('%s and then %s, while the sweep is still being torn down, load the model once', async (firstExit, secondExit) => {
    let finishTeardown = () => {}
    daemon.sweepTornDown = new Promise((done) => { finishTeardown = done })
    await startSweeping()
    await press(firstExit)
    await settle()
    await press(secondExit)
    await settle()
    finishTeardown()
    await settle()
    expect(daemon.loads).toEqual(['model-a'])
  })

  it.each(['Continue', 'Skip onboarding', '← Back'])('%s after a finished sweep loads the model once', async (exit) => {
    await startSweeping()
    await finishSweep()
    await press(exit)
    await settle()
    await poll()
    await settle()
    expect(daemon.loads).toEqual(['model-a'])
  })

  it('Back, forward and Continue load it once in all, and are no decline', async () => {
    await startSweeping()
    await finishSweep()
    await press('← Back')
    await settle()
    await poll()
    await press('Continue')
    await atTuneStep()
    await press('Continue')
    await atPayoff()
    expect(daemon.loads).toEqual(['model-a'])
    expect(trackSpy).not.toHaveBeenCalledWith('onboarding', 'decline_autotune')
  })

  it('going back twice from the payoff does not load a model that is up again', async () => {
    await startSweeping()
    await finishSweep()
    await press('Continue')
    await atPayoff()
    await poll()
    await press('← Back')
    await atTuneStep()
    await press('← Back')
    await settle()
    expect(daemon.loads).toEqual(['model-a'])
  })

  it('Back says when the load was refused, and Retry tries it again', async () => {
    await startSweeping()
    await finishSweep()
    daemon.loadError = new Error('ComfyUI is rendering.')
    await press('← Back')
    await waitFor(() => expect(screen.getByText("The load didn't finish")).toBeInTheDocument())
    daemon.loadError = null
    await press('Retry')
    await settle()
    expect(daemon.loads).toEqual(['model-a', 'model-a'])
  })
})

describe('leaving the auto-tune step after another model was chosen', () => {
  it.each<[string, Parameters<typeof daemon.set>[0]]>([
    ['is up', { engineState: 'running', modelKey: 'model-b', lastLoaded: 'model-b' }],
    // The daemon names no model while the old one stops and the new one waits its turn.
    ['is about to load', { engineState: 'stopping', modelKey: null, lastLoaded: 'model-b' }],
    ['failed to load', { engineState: 'error', modelKey: null, lastLoaded: 'model-b' }],
    ['is being auto-tuned, between two candidates', { engineState: 'stopped', modelKey: null, bench: { running: true, modelKey: 'model-b' } }],
  ])('never loads the tuned one over it: it %s', async (_when, view) => {
    await startSweeping()
    await finishSweep()
    daemon.set(view)
    await press('Skip onboarding')
    await settle()
    expect(daemon.loads).toEqual([])
  })

  it('does not queue behind a load of the tuned model that is under way', async () => {
    await startSweeping()
    await finishSweep()
    daemon.set({ engineState: 'stopping', modelKey: null })
    await press('Skip onboarding')
    await settle()
    expect(daemon.loads).toEqual([])
  })
})

it('leaves a model alone when auto-tune was never run, and Continue counts as declining', async () => {
  await openTuneStep()
  await press('Continue')
  await atPayoff()
  expect(daemon.loads).toEqual([])
  expect(trackSpy).toHaveBeenCalledWith('onboarding', 'decline_autotune')
})

describe('the auto-tune copy', () => {
  it('says what auto-tune does and that chat waits, and offers to stop it only while there is something to stop', async () => {
    await openTuneStep()
    expect(screen.getByText(/can't chat while it runs/)).toBeInTheDocument()
    expect(screen.queryByText(/keep chatting/)).toBeNull()
    expect(screen.queryByText(CANCEL_COPY)).toBeNull()

    await press(/Run auto-tuner/)
    await poll()
    expect(screen.getByText('Stopping the current model…')).toBeInTheDocument()
    expect(screen.getByText(CANCEL_COPY)).toBeInTheDocument()

    daemon.set({ engineState: 'stopped' })
    await poll()
    await settle()
    await poll()
    expect(screen.getByText('Trying a candidate…')).toBeInTheDocument()
    expect(screen.getByText(CANCEL_COPY)).toBeInTheDocument()

    await finishSweep()
    expect(screen.getByText(/Auto-tune finished/)).toBeInTheDocument()
    expect(screen.queryByText(CANCEL_COPY)).toBeNull()
  })

  it('does not point to a result when the sweep ended without one, and says why', async () => {
    await startSweeping()
    daemon.set({ engineState: 'stopped', modelKey: null, bench: { running: false, modelKey: 'model-a', done: true, error: 'No candidate completed successfully.' } })
    await poll()
    expect(screen.queryByText(/Auto-tune finished/)).toBeNull()
    expect(screen.getByText('No candidate completed successfully.')).toBeInTheDocument()
  })
})
