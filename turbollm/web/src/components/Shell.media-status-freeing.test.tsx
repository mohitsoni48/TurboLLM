// The header chip through the start of a render that unloads the running chat model (MGEN-C-080.3, sv-006), driven
// through the real App and Shell by the exact `mgen.*` events the daemon sends for it, in its order (captured from
// the daemon's queue: queued, running, starting, freeing_gpu with the queue holding the GPU, rendering before
// ComfyUI reports a sampling step, then each step). The freeing stage names the model being unloaded, which the job
// snapshot carries as `model` (src/media/test/progress-freeing-model.test.ts), and a rendering stage shows its step and
// total only once the job has reported them. A real-app run showed "Freeing the GPU (unloading )" and
// "Rendering, step of" in the chip.
import { act, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type RenderedApp, renderApp, shortenElementErrors } from '../test/mgen-app'
import { type FakeDaemon, installFakeDaemon } from '../test/mgen-fake-daemon'
import { specText } from '../test/mgen-spec-strings'
import { chip, findChip, normalised, waitForEventStream } from '../test/mgen-status-surfaces'

vi.mock('../screens/WorkspaceScreen', async () => (await import('../test/mgen-placeholder-screens')).placeholderScreen('WorkspaceScreen'))
vi.mock('../screens/ModelsScreen', async () => (await import('../test/mgen-placeholder-screens')).placeholderScreen('ModelsScreen'))
vi.mock('../screens/EnginesScreen', async () => (await import('../test/mgen-placeholder-screens')).placeholderScreen('EnginesScreen'))
vi.mock('../screens/CustomizeScreen', async () => (await import('../test/mgen-placeholder-screens')).placeholderScreen('CustomizeScreen'))
vi.mock('../screens/settings/HardwareSection', () => ({ HardwareSection: () => null }))

shortenElementErrors()
vi.setConfig({ testTimeout: 20_000 })

const JOB = 'j-freeing'
const UNLOADED_MODEL = 'Qwen3 1.7B 4bit MLX'

let daemon: FakeDaemon | undefined
let app: RenderedApp | undefined

afterEach(() => {
  app?.unmount()
  app = undefined
  daemon?.uninstall()
  daemon = undefined
  localStorage.clear()
})

async function openChat(): Promise<FakeDaemon> {
  const fake = installFakeDaemon()
  daemon = fake
  app = await renderApp('/workspace/chat')
  await waitForEventStream(fake)
  return fake
}

/** One `mgen.job` event as the daemon's job book sends it. */
function jobEvent(state: string, progress: { step?: number; total?: number; percent?: number; model?: string } = {}): Record<string, unknown> {
  const { step = null, total = null, percent = null, model } = progress
  return { id: JOB, state, stage: state, step, total, percent, jobs_ahead: 0, ...(model === undefined ? {} : { model }) }
}

function queueEvent(holdReason: string | null, queued: number): Record<string, unknown> {
  return { phase: 'running', hold_reason: holdReason, model: null, queued }
}

async function send(fake: FakeDaemon, event: string, data: Record<string, unknown>): Promise<void> {
  await act(async () => {
    fake.emit(event, data)
  })
}

function chipStage(): string {
  const shown = chip()
  if (!shown) throw new Error('the header chip mgen.status.chip is not shown')
  return normalised(within(shown).getByTestId('mgen.status.chip.stage').textContent ?? '')
}

/** A rendering stage whose step or total placeholder was filled with nothing. */
const STEP_WITHOUT_NUMBERS = /step\s+of\b|\bof\s*$/

describe('media generation status chip while a render unloads the chat model', () => {
  it('MGEN-C-080.3 while the job frees the GPU the header chip names the chat model being unloaded', async () => {
    const fake = await openChat()
    await send(fake, 'mgen.job', jobEvent('queued'))
    await send(fake, 'mgen.queue', queueEvent(null, 1))
    await send(fake, 'mgen.job', jobEvent('starting'))
    await send(fake, 'mgen.queue', queueEvent(null, 0))
    await send(fake, 'mgen.job', jobEvent('freeing_gpu', { model: UNLOADED_MODEL }))
    await send(fake, 'mgen.queue', queueEvent('queue', 0))
    await findChip()

    await waitFor(() => expect(chipStage()).toBe(specText('mgen.stage.freeing_gpu', { model: UNLOADED_MODEL })))
  })

  it('MGEN-C-080.3 the header chip never shows a rendering step without its numbers, and shows the step once the job reports one', async () => {
    const fake = await openChat()
    await send(fake, 'mgen.job', jobEvent('queued'))
    await send(fake, 'mgen.queue', queueEvent(null, 1))
    await send(fake, 'mgen.job', jobEvent('starting'))
    await send(fake, 'mgen.queue', queueEvent(null, 0))
    await send(fake, 'mgen.job', jobEvent('freeing_gpu', { model: UNLOADED_MODEL }))
    await send(fake, 'mgen.queue', queueEvent('queue', 0))
    await findChip()
    await waitFor(() => expect(chipStage()).toMatch(/^Freeing the GPU/))
    const shown = [chipStage()]

    await send(fake, 'mgen.job', jobEvent('rendering'))
    await waitFor(() => expect(chipStage()).not.toMatch(/^Freeing the GPU/))
    shown.push(chipStage())
    await send(fake, 'mgen.job', jobEvent('rendering', { step: 1, total: 20, percent: 57.1 }))
    await waitFor(() => expect(chipStage()).toBe(specText('mgen.stage.rendering', { step: 1, total: 20 })))
    shown.push(chipStage())

    expect(shown.filter((text) => STEP_WITHOUT_NUMBERS.test(text)), `chip stages shown: ${JSON.stringify(shown)}`).toEqual([])
  })
})
