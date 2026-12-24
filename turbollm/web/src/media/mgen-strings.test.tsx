// Parent-owned text comes from `mgen.*` string keys and numbers follow the locale (MGEN-C-083, MGEN-C-114).
// MGEN-C-083.1 runs the real App under a pseudo-locale catalogue given through the planned strings provider
// (web/src/media/mgen-strings.ts, `MgenStringsProvider({ catalogue })`) and collects every visible text and
// accessible name of each parent-owned surface in each of its states: anything outside the pseudo-locale markers
// that is not a filled-in value is a hard-coded word (checks.md inspect:mgen-status-strings-from-keys).
// MGEN-C-083.2 opens the panel in a browser whose locale is de-DE, then en-US as the control
// (checks.md flow:mgen-status-locale).
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentType, ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type RenderedApp, renderApp, shortenElementErrors } from '../test/mgen-app'
import { COMFYUI_ADDRESS, type FakeDaemon, type FakeDaemonOptions, installFakeDaemon } from '../test/mgen-fake-daemon'
import { pseudoLocalised, SPEC_STRINGS, specText, unmarkedText, wholePercent } from '../test/mgen-spec-strings'
import { MGNB_STRINGS } from '../test/mgnb-spec'
import {
  block,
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
  vi.restoreAllMocks()
})

type Catalogue = Record<string, string>
type StringsModule = Record<string, unknown> & { MgenStringsProvider?: ComponentType<{ catalogue: Catalogue; children: ReactNode }> }

const plannedStringsModule = import.meta.glob<StringsModule>('./mgen-strings.ts')

/** The planned strings module, or a failure naming the missing seam. */
async function loadStringsModule(): Promise<StringsModule> {
  const load = plannedStringsModule['./mgen-strings.ts']
  if (!load) throw new Error('MGEN-C-083.1: planned seam web/src/media/mgen-strings.ts is missing (plan section 2, MgenStringsProvider)')
  return load()
}

/** The module's own default catalogue: its exported object whose keys are all `mgen.` string keys. */
function defaultCatalogue(module: StringsModule): Catalogue {
  for (const value of Object.values(module)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const keys = Object.keys(value)
      if (keys.length > 0 && keys.every((key) => key.startsWith('mgen.'))) return value as Catalogue
    }
  }
  throw new Error('web/src/media/mgen-strings.ts exports no catalogue object keyed by mgen. string keys')
}

/** Values the UI fills into placeholders, which stay unmarked: the scene's model, machine and ComfyUI address,
 *  availability and link states, numbers, percents and sizes. */
const FILLED_VALUES = [COMFYUI_ADDRESS, MODEL, 'studio-pc', 'ready', 'not_configured', 'starting', 'reachable', 'unreachable']
const VALUE_TOKENS = /[\d\s.,:;()%/+\-–—·×]+|\b[kKMGT]?i?B\b/g

/** Every visible text and accessible name inside `element` that is not inside pseudo-locale markers, apart from
 *  FILLED_VALUES and the `filled` values of this surface (a model name and a failure reason). */
function unmarkedWords(element: Element, filled: readonly string[] = []): string[] {
  const texts = [element.textContent ?? '']
  for (const node of [element, ...element.querySelectorAll('*')]) {
    for (const attribute of ['aria-label', 'title', 'placeholder', 'alt']) {
      const value = node.getAttribute(attribute)
      if (value) texts.push(value)
    }
  }
  return texts.flatMap((text) => {
    let rest = unmarkedText(text)
    for (const value of [...FILLED_VALUES, ...filled].sort((a, b) => b.length - a.length)) rest = rest.split(value).join(' ')
    const left = rest.replace(VALUE_TOKENS, ' ').trim()
    return left ? [left] : []
  })
}

/** The approved Strings tables of sub-features that place controls inside the parent's surfaces (nsfw-blur's switch
 *  sits in `mgen.settings.section`). Their text comes from their own keys, so it is marked too; text from no key at
 *  all stays unmarked. */
const SUB_FEATURE_STRINGS: Readonly<Record<string, string>> = MGNB_STRINGS

function expectAllFromKeys(testId: string, state: string): void {
  const element = screen.getByTestId(testId)
  expect(unmarkedWords(element), `unmarked text in ${testId} (${state})`).toEqual([])
}

describe('parent-owned text and locale', () => {
  it('MGEN-C-083.1 every visible text of the Media generation category, chip, panel, block and start fields comes from an mgen. string key (or the key of a sub-feature placing a control there)', async () => {
    const strings = await loadStringsModule()
    const Provider = strings.MgenStringsProvider
    if (typeof Provider !== 'function') throw new Error('web/src/media/mgen-strings.ts exports no MgenStringsProvider component')
    const english = defaultCatalogue(strings)
    for (const [key, text] of Object.entries(SPEC_STRINGS)) expect(english[key], `catalogue text of ${key}`).toBe(text)
    const pseudo = Object.fromEntries(Object.entries({ ...SUB_FEATURE_STRINGS, ...english }).map(([key, text]) => [key, pseudoLocalised(text)]))

    daemon = installFakeDaemon({ scene: { storage: { total: { count: 2, bytes: 3_000_000 }, image: { count: 2, bytes: 3_000_000 }, video: { count: 0, bytes: 0 } } } })
    app = await renderApp('/settings?section=media_generation', (tree) => <Provider catalogue={pseudo}>{tree}</Provider>)
    await waitForEventStream(daemon)
    const user = userEvent.setup()

    await screen.findByTestId('mgen.settings.section', {}, { timeout: 3_000 })
    expectAllFromKeys('settings.category.media_generation', 'sidebar entry')
    expectAllFromKeys('mgen.settings.section', 'ComfyUI ready')
    await publish(daemon, { availability: 'not_configured' })
    await screen.findByTestId('mgen.settings.setup.message')
    expectAllFromKeys('mgen.settings.section', 'not configured')
    await publish(daemon, { availability: 'ready' })

    await publish(daemon, rendering(12, 20, 42.7, 1))
    await findChip()
    expectAllFromKeys('mgen.status.chip', 'rendering')
    await openPanel(user)
    expectAllFromKeys('mgen.status.panel', 'rendering')
    await user.keyboard('{Escape}')

    await app.navigateTo('/settings?section=network')
    await screen.findByTestId('mgen.status.block')
    expectAllFromKeys('mgen.status.block', 'rendering')
    for (const id of ['mgen.settings.comfyui_start_command', 'mgen.settings.comfyui_working_folder', 'mgen.settings.comfyui_start_hint']) {
      expectAllFromKeys(id, 'empty')
    }
    for (const id of ['mgen.settings.comfyui_start_command', 'mgen.settings.comfyui_working_folder']) {
      const field = screen.getByTestId(id)
      await user.type(field.matches('input, textarea') ? field : field.querySelector('input, textarea')!, 'run comfy')
      expectAllFromKeys(id, 'filled')
    }

    await publish(daemon, GATE_ONLY_HOLD)
    await waitFor(() => expect(textIn(block(), 'mgen.status.running_job')).toContain('⟦'))
    expectAllFromKeys('mgen.status.chip', 'gate-only hold')
    expectAllFromKeys('mgen.status.block', 'gate-only hold')
    await publish(daemon, RELOADING)
    await waitFor(() => expect(textIn(screen.getByTestId('mgen.status.chip'), 'mgen.status.chip.stage')).toContain(MODEL))
    expectAllFromKeys('mgen.status.chip', 'reloading')
    await publish(daemon, IDLE)
  })

  it('MGEN-C-083.1 the start fields read-only in a remote browser, with local_only, take their text from mgen. keys, and a hard-coded string is reported (control run)', async () => {
    const strings = await loadStringsModule()
    const Provider = strings.MgenStringsProvider
    if (typeof Provider !== 'function') throw new Error('web/src/media/mgen-strings.ts exports no MgenStringsProvider component')
    const english = defaultCatalogue(strings)
    const pseudo = Object.fromEntries(Object.entries(english).map(([key, text]) => [key, pseudoLocalised(text)]))
    const remoteSettings = async (catalogue: Catalogue) => {
      daemon = installFakeDaemon({ browser: 'remote', comfyui: { startCommand: 'run comfy', workingFolder: '/work/comfy' } })
      app = await renderApp('/settings?section=network', (tree) => <Provider catalogue={catalogue}>{tree}</Provider>)
      await waitForEventStream(daemon)
      await screen.findByTestId('mgen.settings.local_only', {}, { timeout: 3_000 })
    }

    await remoteSettings(pseudo)
    for (const id of ['mgen.settings.comfyui_start_command', 'mgen.settings.comfyui_working_folder', 'mgen.settings.comfyui_start_hint', 'mgen.settings.local_only']) {
      expectAllFromKeys(id, 'read-only in a remote browser')
    }
    app?.unmount()
    app = undefined
    daemon?.uninstall()
    daemon = undefined

    // Control: the harness hard-codes one string (the local-only note in plain English); the collection reports it.
    await remoteSettings({ ...pseudo, 'mgen.settings.local_only': specText('mgen.settings.local_only') })
    expect(unmarkedWords(screen.getByTestId('mgen.settings.local_only')), 'the hard-coded string is reported').toEqual([specText('mgen.settings.local_only')])
  })

  it('MGEN-C-083.1 MGEN-C-036.10 the backend line, the modes line, the shares GPU description, the reload-failed notice and the pending engine label come from mgen. keys, and a hard-coded action label is reported (control run)', async () => {
    const strings = await loadStringsModule()
    const Provider = strings.MgenStringsProvider
    if (typeof Provider !== 'function') throw new Error('web/src/media/mgen-strings.ts exports no MgenStringsProvider component')
    const english = defaultCatalogue(strings)
    const pseudo = Object.fromEntries(Object.entries({ ...SUB_FEATURE_STRINGS, ...english }).map(([key, text]) => [key, pseudoLocalised(text)]))
    const reason = 'model file unreadable'
    const failedEngine = { id: 'llama', name: 'llama.cpp', state: 'error', error: { message: reason }, reloadFailure: { modelKey: `${MODEL}|Q4`, modelName: MODEL, reason } }
    const openWith = async (catalogue: Catalogue) => {
      daemon = installFakeDaemon({ engine: failedEngine })
      app = await renderApp('/settings?section=media_generation', (tree) => <Provider catalogue={catalogue}>{tree}</Provider>)
      await waitForEventStream(daemon)
      await screen.findByTestId('mgen.settings.section', {}, { timeout: 3_000 })
      return screen.findByTestId('mgen.reload.notice', {}, { timeout: 3_000 })
    }

    await openWith(pseudo)
    expectAllFromKeys('mgen.settings.backend_row', 'backend line and modes line')
    expectAllFromKeys('mgen.settings.shares_gpu_row', 'shares GPU row with its description')
    expect(unmarkedWords(screen.getByTestId('mgen.reload.notice'), [MODEL, reason]), 'unmarked text in mgen.reload.notice').toEqual([])
    await act(async () => daemon?.setEngine({ id: 'llama', name: 'llama.cpp', state: 'reload_pending', pendingReload: { modelKey: `${MODEL}|Q4`, modelName: MODEL } }))
    const engineState = await screen.findByTestId('shell.engine_state', {}, { timeout: 3_000 })
    await waitFor(() => expect(engineState.textContent).toContain('⟦'))
    expect(unmarkedText(engineState.textContent ?? '').trim(), 'the pending engine label outside markers').toBe('')
    app?.unmount()
    app = undefined
    daemon?.uninstall()
    daemon = undefined

    // Control: the harness hard-codes the load again label in plain English; the collection reports it.
    await openWith({ ...pseudo, 'mgen.reload.load_again': specText('mgen.reload.load_again', { model: '{model}' }) })
    expect(unmarkedWords(screen.getByTestId('mgen.reload.notice'), [MODEL, reason]).join(' '), 'the hard-coded action label is reported').toContain('again')
  })

  /** The storage and running lines of the status panel in a browser whose locale is `locale`. */
  async function panelInLocale(locale: string, options: FakeDaemonOptions): Promise<{ storage: string; running: string }> {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue(locale)
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue([locale])
    daemon = installFakeDaemon(options)
    app = await renderApp('/workspace/chat')
    await waitForEventStream(daemon)
    await publish(daemon, rendering(427, 1000, 42.7, 0))
    const opened = await openPanel(userEvent.setup())
    const shown = { storage: textIn(opened, 'mgen.status.storage'), running: textIn(opened, 'mgen.status.running_job') }
    app.unmount()
    app = undefined
    daemon.uninstall()
    daemon = undefined
    vi.restoreAllMocks()
    return shown
  }

  it('MGEN-C-083.2 in de-DE the panel storage size uses a decimal comma and the percent the locale format with no decimals; en-US is the control', async () => {
    const options: FakeDaemonOptions = {
      scene: { storage: { total: { count: 3, bytes: 1_500_000 }, image: { count: 3, bytes: 1_500_000 }, video: { count: 0, bytes: 0 } } },
    }
    const german = await panelInLocale('de-DE', options)
    const storagePrefix = specText('mgen.status.storage', { count: 3, size: '\u0000' }).split('\u0000')[0]
    expect(german.storage).toContain(storagePrefix)
    const germanSize = german.storage.slice(storagePrefix.length)
    expect(germanSize).toMatch(/\d,\d/)
    expect(germanSize).not.toContain('.')
    expect(german.running).toContain(normalised(wholePercent(42.7, 'de-DE')))

    const english = await panelInLocale('en-US', options)
    expect(english.storage.slice(storagePrefix.length)).toMatch(/\d\.\d/)
    expect(english.running).toContain(wholePercent(42.7, 'en-US'))
    expect(within(document.body).queryByTestId('mgen.status.panel')).toBeNull()
  })
})
