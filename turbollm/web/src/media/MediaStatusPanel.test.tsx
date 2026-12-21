// The media generation status panel (opened from the header chip) and the status block in Settings > ComfyUI
// (MGEN-C-080, MGEN-C-085), driven through the real App over the fake daemon. Both render the same status shape
// and update live from the `mgen.*` events, so the checks read them side by side: the panel open over the
// Settings > Network & sharing screen that holds the block (checks.md flow:mgen-status-panel-and-block,
// flow:mgen-status-live-percent, flow:mgen-status-gate-only). Selection by test ID only; text from common.md.
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { placePageMarker, type RenderedApp, renderApp, shortenElementErrors } from '../test/mgen-app'
import { type FakeDaemon, type FakeDaemonOptions, FOUR_ITEMS_16_MB, installFakeDaemon } from '../test/mgen-fake-daemon'
import { specText, wholePercent } from '../test/mgen-spec-strings'
import {
  block,
  chip,
  findChip,
  GATE_ONLY_HOLD,
  IDLE,
  MODEL,
  normalised,
  openPanel,
  publish,
  RELOADING,
  rendering,
  textIn,
  waitForEventStream,
} from '../test/mgen-status-surfaces'

vi.mock('../screens/WorkspaceScreen', async () => (await import('../test/mgen-placeholder-screens')).placeholderScreen('WorkspaceScreen'))
vi.mock('../screens/settings/HardwareSection', () => ({ HardwareSection: () => null }))

shortenElementErrors()
// The whole app loads its screens' code on first use, which a cold run can take seconds for.
vi.setConfig({ testTimeout: 20_000 })

let daemon: FakeDaemon | undefined
let app: RenderedApp | undefined

afterEach(() => {
  app?.unmount()
  app = undefined
  daemon?.uninstall()
  daemon = undefined
  for (const marker of document.querySelectorAll('[data-page-marker]')) marker.remove()
})

/** Settings > Network & sharing, which holds the ComfyUI section and its status block. */
const COMFYUI_SETTINGS = '/settings?section=network'

async function openApp(path: string, options: FakeDaemonOptions = {}): Promise<FakeDaemon> {
  const fake = installFakeDaemon(options)
  daemon = fake
  app = await renderApp(path)
  await waitForEventStream(fake)
  return fake
}

const runningLine = (step: number, total: number) =>
  specText('mgen.status.running_job', { stage: specText('mgen.stage.rendering', { step, total }) })
const COMFYUI_RUNNING = specText('mgen.status.running_job', { stage: specText('mgen.status.comfyui_rendering') })
const RELOADING_STAGE = specText('mgen.stage.reloading', { model: MODEL })
const IDLE_LINE = specText('mgen.status.idle')
const GPU_HELD = specText('mgen.status.gpu_held')

/** The storage line's size part, for a line of `string:mgen.status.storage` showing `count` items. */
function storageSize(line: string, count: number): string {
  const [before, after] = specText('mgen.status.storage', { count, size: '\u0000' }).split('\u0000')
  expect(line.startsWith(before), `storage line "${line}" starts with "${before}"`).toBe(true)
  expect(line.endsWith(after), `storage line "${line}" ends with "${after}"`).toBe(true)
  return line.slice(before.length, line.length - after.length)
}

/** The full status as both the panel and the block show it while j1 renders with one job queued. */
function expectRenderingDetails(surface: HTMLElement, where: string, step: number, percent: number): void {
  expect(textIn(surface, 'mgen.status.backend_state'), `${where} backend state`).toMatch(/ready/i)
  expect(textIn(surface, 'mgen.status.backend_state'), `${where} backend state`).toContain(
    specText('mgen.status.backend_state', { state: '\u0000' }).split('\u0000')[0],
  )
  expect(textIn(surface, 'mgen.status.queue_length'), `${where} queue length`).toContain(specText('mgen.status.queue_length', { count: 1 }))
  expect(textIn(surface, 'mgen.status.running_job'), `${where} running job`).toContain(runningLine(step, 20))
  expect(textIn(surface, 'mgen.status.running_job'), `${where} running job percent`).toContain(wholePercent(percent))
  expect(textIn(surface, 'mgen.status.gpu_held'), `${where} GPU held`).toContain(GPU_HELD)
}

describe('media generation status panel and Settings > ComfyUI status block', () => {
  it('MGEN-C-080.1 while a job renders the status panel and the Settings > ComfyUI block each show the backend ready, the queue length and the GPU held', async () => {
    const fake = await openApp(COMFYUI_SETTINGS)
    await publish(fake, rendering(12, 20, 42.7, 1))
    const opened = await openPanel(userEvent.setup())

    expectRenderingDetails(opened, 'panel', 12, 42.7)
    expectRenderingDetails(block(), 'Settings > ComfyUI block', 12, 42.7)

    // Negative: once the job ended and the model is back, the GPU held line is gone and the running line reads idle.
    await publish(fake, IDLE)
    await waitFor(() => expect(textIn(block(), 'mgen.status.running_job')).toContain(IDLE_LINE))
    expect(within(block()).queryByTestId('mgen.status.gpu_held')).toBeNull()
  })

  it('MGEN-C-080.2 with the forwarding backend the status panel names the linked machine and whether it is reachable, live', async () => {
    const fake = await openApp('/workspace/chat', {
      scene: { backend: 'forward', link: { machine: 'studio-pc', state: 'reachable' } },
      settings: { mediaGeneration: { backend: 'forward', sharesGpu: false, linkId: 'link-1' } },
    })
    await publish(fake, rendering(5, 20, 20.5, 0))
    const opened = await openPanel(userEvent.setup())
    const marker = placePageMarker()
    const pattern = specText('mgen.status.linked_machine', { machine: 'studio-pc', link_state: '\u0000' }).split('\u0000')[0]

    const reachable = textIn(opened, 'mgen.status.linked_machine')
    expect(reachable).toContain(pattern)

    await publish(fake, { availability: 'forward_unreachable', link: { machine: 'studio-pc', state: 'unreachable' } })
    await waitFor(() => expect(textIn(screen.getByTestId('mgen.status.panel'), 'mgen.status.linked_machine')).not.toBe(reachable))
    const unreachable = textIn(screen.getByTestId('mgen.status.panel'), 'mgen.status.linked_machine')
    expect(unreachable).toContain(pattern)
    expect(marker.isConnected).toBe(true)
  })

  it('MGEN-C-080.6 the status panel and the Settings > ComfyUI block show the storage summary item count and total size', async () => {
    const fake = await openApp(COMFYUI_SETTINGS, { scene: { storage: FOUR_ITEMS_16_MB } })
    await publish(fake, rendering(12, 20, 42.7, 1))
    const opened = await openPanel(userEvent.setup())

    for (const [where, surface] of [
      ['panel', opened],
      ['Settings > ComfyUI block', block()],
    ] as const) {
      const size = storageSize(textIn(surface, 'mgen.status.storage'), 4)
      expect(size, `${where} storage size`).toMatch(/^16(?:\.0+)?\s?MB$/)
    }
  })

  it('MGEN-C-080.7 a step event changes the percent in the chip, the panel and the Settings > ComfyUI block without a page reload, all three the same', async () => {
    const fake = await openApp(COMFYUI_SETTINGS)
    await publish(fake, rendering(1, 1000, 0.3, 0))
    const opened = await openPanel(userEvent.setup())
    const marker = placePageMarker()

    for (const [step, percent] of [
      [32, 3.2],
      [175, 17.5],
      [645, 64.5],
      [881, 88.1],
    ]) {
      await publish(fake, rendering(step, 1000, percent, 0))
      const shown = wholePercent(percent)
      await waitFor(() => expect(textIn(chip()!, 'mgen.status.chip.percent')).toBe(shown), { timeout: 500 })
      expect(textIn(opened, 'mgen.status.running_job'), `panel at step ${step}`).toContain(shown)
      expect(textIn(block(), 'mgen.status.running_job'), `block at step ${step}`).toContain(shown)
    }
    expect(marker.isConnected).toBe(true)
  })

  it('MGEN-C-080.9 during a gate-only hold the panel and the block show ComfyUI rendering as the running job and the GPU held', async () => {
    const fake = await openApp(COMFYUI_SETTINGS)
    await publish(fake, GATE_ONLY_HOLD)
    const opened = await openPanel(userEvent.setup())

    for (const [where, surface] of [
      ['panel', opened],
      ['Settings > ComfyUI block', block()],
    ] as const) {
      expect(textIn(surface, 'mgen.status.running_job'), `${where} running job`).toContain(COMFYUI_RUNNING)
      expect(textIn(surface, 'mgen.status.gpu_held'), `${where} GPU held`).toContain(GPU_HELD)
    }

    await publish(fake, IDLE)
    await waitFor(() => expect(textIn(block(), 'mgen.status.running_job')).toContain(IDLE_LINE))
    expect(within(block()).queryByTestId('mgen.status.gpu_held')).toBeNull()
  })

  it('MGEN-C-080.10 when the queue drains while the gate node holds, chip, panel and block show ComfyUI rendering and never reloading, then reloading on the release, then the chip goes', async () => {
    const fake = await openApp(COMFYUI_SETTINGS)
    await publish(fake, { ...rendering(18, 20, 90.4, 0), hold_reason: 'both' })
    const opened = await openPanel(userEvent.setup())

    await act(async () => {
      fake.finishJob('j1', ['m1'], GATE_ONLY_HOLD)
    })
    await waitFor(() => expect(textIn(block(), 'mgen.status.running_job')).toContain(COMFYUI_RUNNING))
    expect(textIn(chip()!, 'mgen.status.chip.stage')).toContain(specText('mgen.status.comfyui_rendering'))
    expect(within(chip()!).queryByTestId('mgen.status.chip.percent')).toBeNull()
    expect(within(chip()!).queryByTestId('mgen.status.chip.queue_length')).toBeNull()
    expect(textIn(opened, 'mgen.status.running_job')).toContain(COMFYUI_RUNNING)
    for (const surface of [chip()!, opened, block()]) expect(normalised(surface.textContent ?? '')).not.toContain(RELOADING_STAGE)

    await publish(fake, RELOADING)
    await waitFor(() => expect(textIn(chip()!, 'mgen.status.chip.stage')).toContain(RELOADING_STAGE))
    expect(textIn(screen.getByTestId('mgen.status.panel'), 'mgen.status.running_job')).toContain(RELOADING_STAGE)
    expect(textIn(block(), 'mgen.status.running_job')).toContain(RELOADING_STAGE)
    expect(within(block()).queryByTestId('mgen.status.gpu_held')).toBeNull()

    await publish(fake, IDLE)
    await waitFor(() => expect(chip()).toBeNull())
  })

  it('MGEN-C-080.11 with the gate toggle on, a TurboLLM job goes from its stages to reloading to idle and never shows ComfyUI rendering', async () => {
    const fake = await openApp(COMFYUI_SETTINGS)
    const comfyui = specText('mgen.status.comfyui_rendering')
    const samples: string[] = []
    const sample = () => {
      for (const surface of [chip(), screen.queryByTestId('mgen.status.panel'), block()]) {
        if (surface) samples.push(normalised(surface.textContent ?? ''))
      }
    }

    await publish(fake, { phase: 'running', hold_reason: 'queue', running: { id: 'j1', stage: 'freeing_gpu', step: null, total: null, percent: null }, queued: 0, model: MODEL })
    await openPanel(userEvent.setup())
    sample()
    for (const step of [1, 10, 20]) {
      await publish(fake, rendering(step, 20, step * 5 - 0.5, 0))
      await waitFor(() => expect(textIn(chip()!, 'mgen.status.chip.stage')).toContain(specText('mgen.stage.rendering', { step, total: 20 })))
      sample()
    }
    await publish(fake, RELOADING)
    await waitFor(() => expect(textIn(block(), 'mgen.status.running_job')).toContain(RELOADING_STAGE))
    expect(textIn(chip()!, 'mgen.status.chip.stage')).toContain(RELOADING_STAGE)
    sample()
    await publish(fake, IDLE)
    await waitFor(() => expect(chip()).toBeNull())
    sample()

    expect(samples.filter((text) => text.includes(comfyui))).toEqual([])
    expect(textIn(block(), 'mgen.status.running_job')).toContain(IDLE_LINE)
  })
})

describe('whole-number percent everywhere it is shown', () => {
  /** The percent the chip, the panel and the block show for one status percent. */
  async function shownPercent(percent: number): Promise<{ chip: string; panel: string; block: string }> {
    const fake = await openApp(COMFYUI_SETTINGS)
    await publish(fake, rendering(427, 1000, percent, 0))
    const opened = await openPanel(userEvent.setup())
    return {
      chip: textIn(await findChip(), 'mgen.status.chip.percent'),
      panel: textIn(opened, 'mgen.status.running_job'),
      block: textIn(block(), 'mgen.status.running_job'),
    }
  }

  it('MGEN-C-085.1 a job at 42.7 percent shows 42 in the locale format in the chip, the panel and the block', async () => {
    const shown = await shownPercent(42.7)
    expect(shown.chip).toBe(wholePercent(42.7))
    expect(shown.panel).toContain(wholePercent(42))
    expect(shown.block).toContain(wholePercent(42))
    for (const text of Object.values(shown)) {
      expect(text).not.toContain(wholePercent(43))
      expect(text).not.toMatch(/\d[.,]\d+\s?%/)
    }
  })

  it('MGEN-C-085.2 a job at 99.9 percent shows 99, not 100', async () => {
    const shown = await shownPercent(99.9)
    expect(shown.chip).toBe(wholePercent(99))
    expect(shown.panel).toContain(wholePercent(99))
    expect(shown.block).toContain(wholePercent(99))
    for (const text of Object.values(shown)) expect(text).not.toContain(wholePercent(100))
  })
})
