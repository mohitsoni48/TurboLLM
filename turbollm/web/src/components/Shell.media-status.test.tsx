// The media generation status chip in the app shell's header (MGEN-C-080, MGEN-C-084, MGEN-W-004), driven through
// the real App and Shell over the fake daemon: the chip comes from the daemon's status and the `mgen.*` events on
// the one event stream, on every screen of the shell's navigation. Elements are selected by test ID only, and every
// expected text comes from common.md's Strings table (checks.md flow:mgen-status-chip, flow:mgen-status-gate-only,
// a11y:mgen-status-chip-keyboard, -announcements, -comfyui-name, flow:mgen-remote-status-chip).
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setAuthToken } from '../lib/api'
import { accessibilityViolations, focusTarget, recordAnnouncements, tabUntilFocused } from '../test/mgen-a11y'
import { placePageMarker, type RenderedApp, renderApp, SHELL_SCREENS, shortenElementErrors } from '../test/mgen-app'
import { type Credential, type FakeDaemon, installFakeDaemon } from '../test/mgen-fake-daemon'
import { specText, wholePercent } from '../test/mgen-spec-strings'
import {
  chip,
  findChip,
  GATE_ONLY_HOLD,
  IDLE,
  MODEL,
  normalised,
  openPanel,
  panel,
  publish,
  RELOADING,
  rendering,
  waitForEventStream,
} from '../test/mgen-status-surfaces'

vi.mock('../screens/WorkspaceScreen', async () => (await import('../test/mgen-placeholder-screens')).placeholderScreen('WorkspaceScreen'))
vi.mock('../screens/ModelsScreen', async () => (await import('../test/mgen-placeholder-screens')).placeholderScreen('ModelsScreen'))
vi.mock('../screens/EnginesScreen', async () => (await import('../test/mgen-placeholder-screens')).placeholderScreen('EnginesScreen'))
vi.mock('../screens/CustomizeScreen', async () => (await import('../test/mgen-placeholder-screens')).placeholderScreen('CustomizeScreen'))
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
  localStorage.clear()
  for (const marker of document.querySelectorAll('[data-page-marker]')) marker.remove()
})

async function openApp(path = '/workspace/chat', credential: Credential = 'owner'): Promise<FakeDaemon> {
  const fake = installFakeDaemon({ credential })
  daemon = fake
  if (credential !== 'owner') setAuthToken(`${credential}-token`)
  app = await renderApp(path)
  if (credential === 'remote_without_media') {
    // The daemon refuses this credential the event stream; wait until the page has asked for it.
    await waitFor(() => expect(fake.requests.some((request) => request.path === '/api/v1/events')).toBe(true))
  } else {
    await waitForEventStream(fake)
  }
  return fake
}

function chipParts(): { stage: string; percent: string | null; queueLength: string | null } {
  const shown = chip()
  if (!shown) throw new Error('the header chip mgen.status.chip is not shown')
  const part = (id: string) => {
    const element = within(shown).queryByTestId(id)
    return element ? normalised(element.textContent ?? '') : null
  }
  return { stage: part('mgen.status.chip.stage') ?? '', percent: part('mgen.status.chip.percent'), queueLength: part('mgen.status.chip.queue_length') }
}

const RENDERING_STAGE = specText('mgen.stage.rendering', { step: 12, total: 20 })
const COMFYUI_RENDERING = specText('mgen.status.comfyui_rendering')

describe('media generation status chip in the app shell', () => {
  it('MGEN-C-080.3 while a job renders the header chip shows its stage, whole-number percent and queue length on every shell screen, and is absent when idle', async () => {
    const fake = await openApp()
    expect(chip()).toBeNull()

    await publish(fake, rendering(12, 20, 42.7, 1))
    await findChip()
    for (const path of SHELL_SCREENS) {
      await app!.navigateTo(path)
      const parts = chipParts()
      expect(parts.stage, `chip stage on ${path}`).toContain(RENDERING_STAGE)
      expect(parts.percent, `chip percent on ${path}`).toBe(wholePercent(42.7))
      expect(parts.queueLength, `chip queue length on ${path}`).toContain(specText('mgen.status.queue_length', { count: 1 }))
    }

    await publish(fake, IDLE)
    await waitFor(() => expect(chip()).toBeNull())
  })

  it('MGEN-C-080.4 activating the header chip opens the status panel, and closing it returns to the same screen without a page load', async () => {
    const fake = await openApp('/workspace/chat')
    await publish(fake, rendering(12, 20, 42.7, 1))
    const marker = placePageMarker()
    const user = userEvent.setup()

    const opened = await openPanel(user)
    expect(opened).toBeVisible()
    await user.click(within(opened).getByTestId('mgen.status.panel.close'))

    await waitFor(() => expect(panel()).toBeNull())
    expect(app!.location()).toBe('/workspace/chat')
    expect(screen.getByTestId('screen.WorkspaceScreen')).toBeInTheDocument()
    expect(marker.isConnected).toBe(true)
    expect(chip()).toBeInTheDocument()
  })

  it('MGEN-C-080.5 while the queue phase is reloading the chip and the panel show the reloading stage naming the model, and the chip disappears once it is loaded', async () => {
    const fake = await openApp()
    await publish(fake, rendering(20, 20, 99.9, 0))
    await findChip()

    await publish(fake, RELOADING)
    const reloading = specText('mgen.stage.reloading', { model: MODEL })
    await waitFor(() => expect(chipParts().stage).toContain(reloading))
    const opened = await openPanel(userEvent.setup())
    expect(normalised(opened.textContent ?? '')).toContain(reloading)

    await publish(fake, IDLE)
    await waitFor(() => expect(chip()).toBeNull())
  })

  it('MGEN-C-080.8 during a gate-only hold the chip shows ComfyUI rendering with no percent and no queue length on every shell screen, and disappears on the gate release', async () => {
    const fake = await openApp()
    expect(chip()).toBeNull()

    await publish(fake, GATE_ONLY_HOLD)
    await findChip()
    for (const path of SHELL_SCREENS) {
      await app!.navigateTo(path)
      const parts = chipParts()
      expect(parts.stage, `chip stage on ${path}`).toContain(COMFYUI_RENDERING)
      expect(parts.percent, `chip percent part on ${path}`).toBeNull()
      expect(parts.queueLength, `chip queue length part on ${path}`).toBeNull()
    }

    // vector mgen_status_view sv-004: a job of TurboLLM's own while the gate node also holds shows the job, not ComfyUI.
    await publish(fake, { ...rendering(3, 20, 10, 0), hold_reason: 'both' })
    await waitFor(() => expect(chipParts().stage).toContain(specText('mgen.stage.rendering', { step: 3, total: 20 })))
    expect(chipParts().stage).not.toContain(COMFYUI_RENDERING)
    expect(chipParts().percent).toBe(wholePercent(10))

    await publish(fake, GATE_ONLY_HOLD)
    await waitFor(() => expect(chipParts().stage).toContain(COMFYUI_RENDERING))
    await publish(fake, IDLE)
    await waitFor(() => expect(chip()).toBeNull())
  })

  it('MGEN-C-084.3 the chip is reached by Tab, is named by chip_label with stage, percent and queue length, opens the panel with Enter and Space, and Escape returns focus to it', async () => {
    const fake = await openApp()
    await publish(fake, rendering(12, 20, 42.7, 1))
    const target = focusTarget(await findChip())
    const user = userEvent.setup()

    await tabUntilFocused(user, target)
    expect(target).toHaveAccessibleName(specText('mgen.status.chip_label', { stage: RENDERING_STAGE, percent: wholePercent(42.7), count: 1 }))

    for (const key of ['{Enter}', ' ']) {
      await user.keyboard(key)
      expect(await screen.findByTestId('mgen.status.panel')).toBeVisible()
      await user.keyboard('{Escape}')
      await waitFor(() => expect(panel()).toBeNull())
      expect(document.activeElement, `focus after Escape (opened with ${key})`).toBe(target)
    }
  })

  it('MGEN-C-084.3 an automated accessibility scan of the chip and of the open panel reports no violations', async () => {
    const fake = await openApp()
    await publish(fake, rendering(12, 20, 42.7, 1))
    const shown = await findChip()
    expect(await accessibilityViolations(shown), 'chip').toEqual([])

    await userEvent.setup().click(focusTarget(shown))
    const opened = await screen.findByTestId('mgen.status.panel')
    expect(await accessibilityViolations(opened), 'open panel').toEqual([])
  })

  it('MGEN-C-084.4 percent changes are not announced; the chip appearing and disappearing are each announced once, politely', async () => {
    const fake = await openApp()
    const log = recordAnnouncements()
    try {
      for (let step = 1; step <= 30; step++) await publish(fake, rendering(step, 30, (step * 100) / 30 - 0.4, 0))
      await findChip()
      await publish(fake, IDLE)
      await waitFor(() => expect(chip()).toBeNull())
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)))
    } finally {
      log.stop()
    }
    expect(log.announcements).toHaveLength(2)
    expect(log.announcements.map((a) => a.politeness)).toEqual(['polite', 'polite'])
  })

  it('MGEN-C-084.5 during a gate-only hold the chip is named chip_label_comfyui, and a rendering job names it chip_label', async () => {
    const fake = await openApp()
    await publish(fake, GATE_ONLY_HOLD)
    const target = focusTarget(await findChip())
    const user = userEvent.setup()

    await tabUntilFocused(user, target)
    expect(target).toHaveAccessibleName(specText('mgen.status.chip_label_comfyui'))
    await user.keyboard('{Enter}')
    expect(await screen.findByTestId('mgen.status.panel')).toBeVisible()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(document.activeElement).toBe(target))

    await publish(fake, IDLE)
    await waitFor(() => expect(chip()).toBeNull())
    await publish(fake, rendering(3, 20, 15.5, 0))
    const control = focusTarget(await findChip())
    expect(control).toHaveAccessibleName(
      specText('mgen.status.chip_label', { stage: specText('mgen.stage.rendering', { step: 3, total: 20 }), percent: wholePercent(15.5), count: 0 }),
    )
  })
})

describe('media generation status chip in remote and LAN browsers', () => {
  /** The chip's three parts after each of three steps of one render, in a browser with this credential. */
  async function chipsDuringRender(credential: Credential): Promise<ReturnType<typeof chipParts>[]> {
    const fake = await openApp('/workspace/chat', credential)
    const seen: ReturnType<typeof chipParts>[] = []
    for (const [step, percent] of [
      [4, 21.3],
      [5, 26.6],
      [6, 31.9],
    ]) {
      await publish(fake, rendering(step, 20, percent, 1))
      await waitFor(() => expect(chipParts().stage).toContain(specText('mgen.stage.rendering', { step, total: 20 })))
      seen.push(chipParts())
    }
    app!.unmount()
    app = undefined
    fake.uninstall()
    daemon = undefined
    localStorage.clear()
    return seen
  }

  it('MGEN-W-004.1 during a render a remote browser with media:generate shows the same chip stage, percent and queue length as a local browser', async () => {
    const local = await chipsDuringRender('owner')
    const remote = await chipsDuringRender('remote_with_media')

    expect(remote).toEqual(local)
    expect(remote.map((parts) => parts.percent)).toEqual([wholePercent(21.3), wholePercent(26.6), wholePercent(31.9)])
  })

  it('MGEN-W-004.2 a remote browser whose credential lacks media:generate shows no chip during a render', async () => {
    // Control: the same render in a remote browser that has the capability shows the chip.
    const withCapability = await chipsDuringRender('remote_with_media')
    expect(withCapability).toHaveLength(3)

    const fake = await openApp('/workspace/chat', 'remote_without_media')
    for (const [step, percent] of [
      [4, 21.3],
      [5, 26.6],
    ]) {
      await publish(fake, rendering(step, 20, percent, 1))
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)))
      expect(chip(), `chip at step ${step}`).toBeNull()
    }
  })
})
