// The reload-failed notice in the app shell and the shell's engine state while a reload is pending (MGEN-C-036.7 to
// .10), driven through the real App and Shell over the fake daemon (plan section 11.4: ReloadNotice in the Shell header
// next to the status chip, `shell.engine_state` on the navigation rail's engine chip). The failure reaches the page as
// the status read's `engine.reloadFailure` and the `engine.reload_failed` event, which the daemon sends only to
// credentials holding `models:load` (the fake daemon applies that filter as the daemon does). Selection by test ID
// only; every expected text comes from common.md's Strings table. checks.md flow:mgen-reload-failure-notice,
// flow:mgen-reload-after-queue (shell samples) and a11y:mgen-reload-notice; the owner's clarify decisions SF-4
// (dismiss hides the notice in that browser only) and SF-7 (the notice shows to any credential with models:load).
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setAuthToken } from '../lib/api'
import { accessibilityViolations, focusTarget, recordAnnouncements, tabUntilFocused } from '../test/mgen-a11y'
import { type RenderedApp, renderApp, SHELL_SCREENS, shortenElementErrors } from '../test/mgen-app'
import { type Credential, type FakeDaemon, type FakeDaemonOptions, installFakeDaemon } from '../test/mgen-fake-daemon'
import { specText } from '../test/mgen-spec-strings'
import { normalised } from '../test/mgen-status-surfaces'

vi.mock('../screens/WorkspaceScreen', () => ({ WorkspaceScreen: () => <textarea data-testid="test.composer" aria-label="Message" /> }))
vi.mock('../screens/ModelsScreen', async () => (await import('../test/mgen-placeholder-screens')).placeholderScreen('ModelsScreen'))
vi.mock('../screens/EnginesScreen', async () => (await import('../test/mgen-placeholder-screens')).placeholderScreen('EnginesScreen'))
vi.mock('../screens/CustomizeScreen', async () => (await import('../test/mgen-placeholder-screens')).placeholderScreen('CustomizeScreen'))
vi.mock('../screens/settings/HardwareSection', () => ({ HardwareSection: () => null }))

shortenElementErrors()
vi.setConfig({ testTimeout: 20_000 })

let daemon: FakeDaemon | undefined
let app: RenderedApp | undefined

afterEach(() => {
  closeApp()
  daemon?.uninstall()
  daemon = undefined
  localStorage.clear()
  sessionStorage.clear()
})

function closeApp(): void {
  app?.unmount()
  app = undefined
}

const MODEL = 'qwen-7b'
const MODEL_KEY = 'qwen-7b|Q4_K_M|1'
const REASON = 'model file unreadable'
const OPTIONS = { ctx: 16_384 }

const FAILED_ENGINE = { id: 'llama', name: 'llama.cpp', state: 'error', error: { message: REASON } }

function failure(reason = REASON): Record<string, unknown> {
  return { model: MODEL, model_key: MODEL_KEY, options: OPTIONS, reason }
}

/** The status read's engine after a failed reload, as a credential holding models:load reads it. */
function failedEngine(reason = REASON): Record<string, unknown> {
  return { ...FAILED_ENGINE, error: { message: reason }, reloadFailure: { modelKey: MODEL_KEY, modelName: MODEL, reason } }
}

async function openApp(options: FakeDaemonOptions = {}, path = '/workspace/chat'): Promise<FakeDaemon> {
  const credential: Credential = options.credential ?? 'owner'
  daemon ??= installFakeDaemon(options)
  if (credential !== 'owner') setAuthToken(`${credential}-token`)
  app = await renderApp(path)
  await waitFor(() => expect(daemon?.openStreams()).toBeGreaterThan(0), { timeout: 5_000 })
  return daemon
}

/** The daemon reports a failed reload: the failure event, then the engine's failed-load state with the failure. */
async function reportFailure(fake: FakeDaemon, reason = REASON): Promise<void> {
  await act(async () => {
    fake.emitReloadFailure(failure(reason))
    fake.setEngine(failedEngine(reason))
  })
}

const notice = (): HTMLElement | null => screen.queryByTestId('mgen.reload.notice')
const findNotice = (): Promise<HTMLElement> => screen.findByTestId('mgen.reload.notice', {}, { timeout: 3_000 })

function engineWrites(fake: FakeDaemon): string[] {
  return fake.requests.filter((request) => request.method !== 'GET' && request.path.startsWith('/api/v1/engine')).map((request) => `${request.method} ${request.path}`)
}

describe('reload-failed notice in the app shell', () => {
  it('MGEN-C-036.7 a failed reload shows the notice on every screen of the shell with reload_failed naming the model, the reason and load again', async () => {
    const fake = await openApp()
    expect(notice(), 'no notice before any failure').toBeNull()
    await reportFailure(fake)

    for (const path of SHELL_SCREENS) {
      await app?.navigateTo(path)
      const shown = await findNotice()
      const text = normalised(within(shown).getByTestId('mgen.reload.notice.text').textContent ?? '')
      expect(text, path).toContain(specText('mgen.error.reload_failed', { model: MODEL }))
      expect(text, path).toContain(REASON)
      expect(text.indexOf(REASON), `${path}: the reason follows the message`).toBeGreaterThan(text.indexOf(MODEL))
      expect(normalised(within(shown).getByTestId('mgen.reload.load_again').textContent ?? ''), path).toBe(specText('mgen.reload.load_again', { model: MODEL }))
    }
  })

  it('MGEN-C-036.7 the notice shows in a remote owner browser, from the status read alone on a page opened after the failure', async () => {
    const fake = installFakeDaemon({ browser: 'remote', engine: failedEngine() })
    daemon = fake
    await openApp({}, '/settings')
    const shown = await findNotice()
    expect(normalised(within(shown).getByTestId('mgen.reload.notice.text').textContent ?? '')).toContain(specText('mgen.error.reload_failed', { model: MODEL }))
  })

  it('MGEN-C-036.7 a newer failure replaces the notice, leaving one notice with the newer reason', async () => {
    const fake = await openApp()
    await reportFailure(fake, 'first reason')
    await findNotice()
    await reportFailure(fake, 'second reason')

    await waitFor(() => expect(normalised(screen.getByTestId('mgen.reload.notice.text').textContent ?? '')).toContain('second reason'))
    expect(screen.getAllByTestId('mgen.reload.notice')).toHaveLength(1)
    expect(screen.getByTestId('mgen.reload.notice.text').textContent).not.toContain('first reason')
  })

  it('MGEN-C-036.7 (SF-7) a credential holding models:load sees the notice without config:read; one without models:load never does', async () => {
    const loader = await openApp({ credential: 'remote_models_load' })
    await reportFailure(loader)
    expect(await findNotice(), 'models:load without config:read').toBeVisible()
    closeApp()
    loader.uninstall()
    daemon = undefined

    const generator = await openApp({ credential: 'remote_with_media' })
    await reportFailure(generator)
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 200)))
    expect(notice(), 'a credential that cannot load models').toBeNull()
  })

  it('MGEN-C-036.7 (SF-4) dismiss removes the notice in this browser only: it sends nothing, loads nothing, and keeps the failed-load state', async () => {
    const fake = await openApp()
    await reportFailure(fake)
    const user = userEvent.setup()
    await user.click(within(await findNotice()).getByTestId('mgen.reload.dismiss'))

    await waitFor(() => expect(notice()).toBeNull())
    expect(engineWrites(fake), 'dismiss sent a request to the daemon').toEqual([])
    const status = (await (await fetch('/api/v1/status')).json()) as { engine: { state: string } }
    expect(status.engine.state, 'the failed-load state is kept').toBe('error')

    // Another browser (its own storage) opened on the same daemon still shows the notice.
    closeApp()
    localStorage.clear()
    sessionStorage.clear()
    await openApp()
    expect(await findNotice(), 'the notice in another browser').toBeVisible()
  })

  it('MGEN-C-036.8 load again asks the daemon to load the model again and the notice disappears once the model runs', async () => {
    const fake = await openApp()
    await reportFailure(fake)
    const user = userEvent.setup()
    await user.click(within(await findNotice()).getByTestId('mgen.reload.load_again'))

    await waitFor(() => expect(engineWrites(fake)).toEqual(['POST /api/v1/engine/reload-again']))
    expect(notice(), 'the notice stays until the model runs').not.toBeNull()
    await act(async () => {
      fake.emit('engine.reload_cleared', { model_key: MODEL_KEY })
      fake.setEngine({ id: 'llama', name: 'llama.cpp', state: 'running' })
    })
    await waitFor(() => expect(notice()).toBeNull())
  })
})

describe('the shell engine state while a reload is pending', () => {
  it('MGEN-C-036.9 the shell engine state reads the reload pending label while a holder remains, Starting while the model loads, never Stopped', async () => {
    const fake = await openApp()
    const state = await screen.findByTestId('shell.engine_state', {}, { timeout: 3_000 })

    await act(async () => fake.setEngine({ id: 'llama', name: 'llama.cpp', state: 'reload_pending', pendingReload: { modelKey: MODEL_KEY, modelName: MODEL } }))
    const pending = specText('mgen.engine.reload_pending')
    await waitFor(() => expect(normalised(state.textContent ?? '')).toContain(pending))
    expect(state.textContent).not.toContain('Stopped')
    expect(focusTarget(state)).toHaveAccessibleName(new RegExp(pending))

    await act(async () => fake.setEngine({ id: 'llama', name: 'llama.cpp', state: 'starting' }))
    await waitFor(() => expect(normalised(state.textContent ?? '')).toContain('Starting'))
    expect(state.textContent).not.toContain(pending)
  })
})

describe('reload-failed notice accessibility', () => {
  it('MGEN-C-036.10 the notice is announced once, politely, without taking focus; its actions are reached by Tab, named, and dismiss by Enter leaves focus on a visible element', async () => {
    const fake = await openApp()
    const user = userEvent.setup()
    const composer = screen.getByTestId('test.composer')
    composer.focus()
    const log = recordAnnouncements()
    try {
      await reportFailure(fake)
      const shown = await findNotice()
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 200)))
      await reportFailure(fake)
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 200)))
      expect(document.activeElement, 'focus stays in the composer').toBe(composer)
      const announced = log.announcements.filter((entry) => entry.text.includes(MODEL))
      expect(announced, 'announcements of the notice').toHaveLength(1)
      expect(announced[0].politeness).toBe('polite')
      expect(announced[0].text).toContain(specText('mgen.error.reload_failed', { model: MODEL }))

      expect(await accessibilityViolations(shown)).toEqual([])
      const loadAgain = within(shown).getByTestId('mgen.reload.load_again')
      const dismiss = within(shown).getByTestId('mgen.reload.dismiss')
      await tabUntilFocused(user, focusTarget(loadAgain))
      expect(focusTarget(loadAgain)).toHaveAccessibleName(specText('mgen.reload.load_again', { model: MODEL }))
      await user.tab()
      expect(document.activeElement).toBe(focusTarget(dismiss))
      expect(focusTarget(dismiss)).toHaveAccessibleName(specText('mgen.reload.dismiss'))
      await user.keyboard('{Enter}')
    } finally {
      log.stop()
    }
    await waitFor(() => expect(notice()).toBeNull())
    expect(document.activeElement, 'focus after dismiss').not.toBe(document.body)
    expect(document.activeElement).toBeVisible()
  })

  it('MGEN-C-036.10 load again operates with Space and with Enter', async () => {
    for (const key of [' ', '{Enter}']) {
      const fake = await openApp()
      await reportFailure(fake)
      const user = userEvent.setup()
      focusTarget(within(await findNotice()).getByTestId('mgen.reload.load_again')).focus()
      await user.keyboard(key)
      await waitFor(() => expect(engineWrites(fake), `load again by ${key}`).toEqual(['POST /api/v1/engine/reload-again']))
      closeApp()
      fake.uninstall()
      daemon = undefined
    }
  })
})
