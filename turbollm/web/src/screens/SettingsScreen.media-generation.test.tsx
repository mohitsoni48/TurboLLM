// Settings > Media generation (its own sidebar category, directly after Network & sharing) and the ComfyUI start
// command and working folder fields in Settings > ComfyUI (MGEN-C-001, MGEN-C-002, MGEN-C-003, MGEN-C-084,
// MGEN-W-001), driven through the real App and SettingsScreen over the fake daemon. Selection by test ID only
// (validation/test-ids.json); every expected text comes from common.md's Strings table (checks.md
// flow:mgen-settings-backend-web, -settings-category, -not-configured, -start-settings, a11y:mgen-settings-*,
// -availability-announcement, -start-fields-and-category-keyboard).
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { accessibilityViolations, describeElement, focusablesIn, focusTarget, recordAnnouncements, tabUntilFocused } from '../test/mgen-a11y'
import { type RenderedApp, renderApp, shortenElementErrors } from '../test/mgen-app'
import { ALL_MODES, type FakeDaemon, type FakeDaemonOptions, installFakeDaemon } from '../test/mgen-fake-daemon'
import { specText } from '../test/mgen-spec-strings'
import { normalised, publish, waitForEventStream } from '../test/mgen-status-surfaces'

vi.mock('../screens/settings/HardwareSection', () => ({ HardwareSection: () => null }))

shortenElementErrors()
// The whole app loads its screens' code on first use, which a cold run can take seconds for.
vi.setConfig({ testTimeout: 20_000 })

let daemon: FakeDaemon | undefined
let app: RenderedApp | undefined

afterEach(() => {
  closeApp()
  daemon?.uninstall()
  daemon = undefined
})

function closeApp(): void {
  app?.unmount()
  app = undefined
}

const MEDIA_GENERATION = '/settings?section=media_generation'
const NETWORK = '/settings?section=network'
/** Settings' existing categories in their existing order (SettingsScreen SETTINGS_CATS), with Media generation
 *  directly after Network & sharing. */
const CATEGORY_ORDER = ['general', 'models', 'voice', 'tools', 'network', 'media_generation', 'experimental', 'system']

async function openSettings(path: string, options: FakeDaemonOptions = {}): Promise<FakeDaemon> {
  daemon ??= installFakeDaemon(options)
  app = await renderApp(path)
  await waitForEventStream(daemon)
  return daemon
}

const byTestId = (id: string, timeout = 3_000) => screen.findByTestId(id, {}, { timeout })

/** The Media generation category's own sections: the parent's backend section and the Workflows section that
 *  media-generation/workflows places in this category (Settings > Media generation > Workflows). */
const MEDIA_GENERATION_SECTION_IDS = ['mgen.settings.section', 'mgwf.section']

/** Every section or region in the Settings pane that belongs to none of the given sections: what another category
 *  would add. A region counts the same as a <section>, so the check does not depend on which one a section uses. */
function sectionsOutside(ownSectionIds: readonly string[]): Element[] {
  const own = ownSectionIds.flatMap((id) => screen.queryAllByTestId(id))
  return [...document.querySelectorAll('main section, main [role="region"]')].filter((candidate) => !own.some((section) => section.contains(candidate)))
}

/** Whether a choice control reads as selected or on: a checked radio or checkbox, or an ARIA checked, selected or
 *  pressed state, on the element or the control inside it. */
function isSelected(element: Element): boolean {
  const control = element.matches('input') ? element : (element.querySelector('input[type="radio"], input[type="checkbox"]') ?? element)
  if (control instanceof HTMLInputElement && (control.type === 'radio' || control.type === 'checkbox')) return control.checked
  return ['aria-checked', 'aria-selected', 'aria-pressed'].some((attribute) => control.getAttribute(attribute) === 'true')
}

/** The text field a test ID names: the input itself, or the one inside it. */
function textField(testId: string): HTMLInputElement | HTMLTextAreaElement {
  const element = screen.getByTestId(testId)
  const field = element.matches('input, textarea') ? element : element.querySelector('input, textarea')
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) throw new Error(`${testId} holds no text field`)
  return field
}

/** `text` as a pattern matching it anywhere in an accessible description. */
function containing(text: string): RegExp {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
}

const START_FIELDS = ['mgen.settings.comfyui_start_command', 'mgen.settings.comfyui_working_folder'] as const
const SAVED_START = { startCommand: 'comfy-launcher --port 8188', workingFolder: '/work/comfy' }

/** Whether a text field refuses typing: read-only, natively or by ARIA. */
function isReadOnly(field: HTMLInputElement | HTMLTextAreaElement): boolean {
  return field.readOnly || field.getAttribute('aria-readonly') === 'true'
}

/** Changes of the start command or working folder the page sent. */
function startFieldWrites(fake: FakeDaemon): unknown[] {
  return fake.requests
    .filter((request) => request.method !== 'GET' && request.path === '/api/v1/settings')
    .map((request) => (request.body as { comfyui?: Record<string, unknown> } | null)?.comfyui)
    .filter((comfyui) => !!comfyui && ('startCommand' in comfyui || 'workingFolder' in comfyui))
}

const MODE_TEXT: Record<string, RegExp> = {
  text_to_image: /text\s+to\s+image/i,
  text_to_video: /text\s+to\s+video/i,
  image_to_image: /image\s+to\s+image/i,
  image_to_video: /image\s+to\s+video/i,
}

describe('Settings > Media generation', () => {
  it('MGEN-C-001.2 shows the backend choice with the selected backend marked and the modes the backend reports', async () => {
    const fake = await openSettings(MEDIA_GENERATION)

    const backend = await byTestId('mgen.settings.backend')
    expect(normalised(backend.textContent ?? '')).toContain(specText('mgen.settings.backend'))
    const comfyui = within(backend).getByTestId('mgen.settings.backend.option.comfyui')
    expect(normalised(comfyui.textContent ?? '')).toContain(specText('mgen.settings.backend_comfyui'))
    expect(isSelected(comfyui)).toBe(true)
    const modes = screen.getByTestId('mgen.settings.modes')
    for (const mode of ALL_MODES) expect(modes.textContent, mode).toMatch(MODE_TEXT[mode])

    // The modes are the ones the backend reports, not a fixed list.
    await publish(fake, { modes: ['text_to_image', 'image_to_image'] })
    await waitFor(() => expect(screen.getByTestId('mgen.settings.modes').textContent).not.toMatch(MODE_TEXT.text_to_video))
    const reported = screen.getByTestId('mgen.settings.modes').textContent
    expect(reported).toMatch(MODE_TEXT.text_to_image)
    expect(reported).toMatch(MODE_TEXT.image_to_image)
    expect(reported).not.toMatch(MODE_TEXT.image_to_video)
  })

  it('MGEN-W-001.1 on a desktop daemon the backend choice lists only ComfyUI, selected', async () => {
    await openSettings(MEDIA_GENERATION)

    const backend = await byTestId('mgen.settings.backend')
    const options = [...backend.querySelectorAll('[data-testid^="mgen.settings.backend.option."]')]
    expect(options.map((option) => option.getAttribute('data-testid'))).toEqual(['mgen.settings.backend.option.comfyui'])
    expect(normalised(options[0].textContent ?? '')).toContain(specText('mgen.settings.backend_comfyui'))
    expect(isSelected(options[0])).toBe(true)
    expect(screen.queryByTestId('mgen.settings.backend.option.forward')).toBeNull()
    expect(normalised(document.body.textContent ?? '')).not.toContain(specText('mgen.settings.backend_forward'))
  })

  it('MGEN-C-001.4 the sidebar lists Media generation directly after Network & sharing, and it shows the backend section and no other category', async () => {
    await openSettings('/settings')
    const user = userEvent.setup()

    const sidebar = await byTestId('settings.sidebar')
    const categories = [...sidebar.querySelectorAll('[data-testid^="settings.category."]')]
    expect(categories.map((entry) => entry.getAttribute('data-testid')?.slice('settings.category.'.length))).toEqual(CATEGORY_ORDER)
    const entry = within(sidebar).getByTestId('settings.category.media_generation')
    expect(normalised(entry.textContent ?? '')).toBe(specText('mgen.settings.title'))

    await user.click(entry)
    const section = await byTestId('mgen.settings.section')
    expect(within(section).getByTestId('mgen.settings.backend')).toBeVisible()
    expect(screen.queryByTestId('settings.comfyui.section')).toBeNull()
    expect(sectionsOutside(MEDIA_GENERATION_SECTION_IDS).map(describeElement)).toEqual([])

    await user.click(within(sidebar).getByTestId('settings.category.network'))
    const comfyui = await byTestId('settings.comfyui.section')
    expect(comfyui).toBeVisible()
    expect(screen.queryByTestId('mgen.settings.section')).toBeNull()
    // Another category's sections are what the check above refuses: here it finds the ComfyUI section.
    expect(sectionsOutside(MEDIA_GENERATION_SECTION_IDS)).toContain(comfyui)

    // The category's own deep link selects it the same way.
    closeApp()
    await openSettings(MEDIA_GENERATION)
    expect(await byTestId('mgen.settings.section')).toBeVisible()
    expect(screen.queryByTestId('settings.comfyui.section')).toBeNull()
    expect(sectionsOutside(MEDIA_GENERATION_SECTION_IDS).map(describeElement)).toEqual([])
  })

  it('MGEN-C-002.3 with no ComfyUI address the category shows the not-configured setup, and its control opens Settings at the ComfyUI section, by click and by Enter', async () => {
    const options: FakeDaemonOptions = { scene: { availability: 'not_configured' }, comfyui: { url: '' } }
    for (const activate of ['click', 'Enter'] as const) {
      daemon?.uninstall()
      daemon = undefined
      await openSettings(MEDIA_GENERATION, options)
      const user = userEvent.setup()

      expect(normalised((await byTestId('mgen.settings.setup.message')).textContent ?? '')).toContain(specText('mgen.setup.not_configured'))
      const open = screen.getByTestId('mgen.settings.setup.open_settings')
      expect(normalised(open.textContent ?? '')).toContain(specText('mgen.setup.open_settings'))
      if (activate === 'click') {
        await user.click(open)
      } else {
        focusTarget(open).focus()
        await user.keyboard('{Enter}')
      }

      const comfyui = await byTestId('settings.comfyui.section')
      expect(comfyui).toBeVisible()
      await waitFor(() => expect(comfyui.contains(document.activeElement), `focus after ${activate}`).toBe(true))
      closeApp()
    }
  })

  it('MGEN-C-084.1 every control of Settings > Media generation is reached by Tab in order, has a label and works with the keyboard', async () => {
    await openSettings(MEDIA_GENERATION, { scene: { availability: 'not_configured' }, comfyui: { url: '' } })
    const user = userEvent.setup()

    const section = await byTestId('mgen.settings.section')
    for (const id of ['mgen.settings.backend.option.comfyui', 'mgen.settings.shares_gpu', 'mgen.settings.setup.open_settings']) {
      expect(within(section).getByTestId(id), id).toBeInTheDocument()
    }
    const controls = focusablesIn(section)
    await tabUntilFocused(user, controls[0])
    for (const [index, control] of controls.entries()) {
      if (index > 0) await user.tab()
      expect(document.activeElement, `Tab stop ${index}`).toBe(control)
      expect(control, `name of ${describeElement(control)}`).toHaveAccessibleName()
    }

    const sharesGpu = focusTarget(screen.getByTestId('mgen.settings.shares_gpu'))
    const before = isSelected(sharesGpu)
    sharesGpu.focus()
    await user.keyboard(' ')
    await waitFor(() => expect(isSelected(sharesGpu)).toBe(!before))

    focusTarget(screen.getByTestId('mgen.settings.setup.open_settings')).focus()
    await user.keyboard('{Enter}')
    expect(await byTestId('settings.comfyui.section')).toBeVisible()
  })

  it('MGEN-C-084.2 a change of availability from starting to ready is announced once, politely', async () => {
    const fake = await openSettings(MEDIA_GENERATION, { scene: { availability: 'starting' } })
    await byTestId('mgen.settings.section')
    const log = recordAnnouncements()
    try {
      await publish(fake, { availability: 'ready' })
      await waitFor(() => expect(log.announcements.length).toBeGreaterThan(0))
      // The same availability again, as a repeated event or a refetch brings it, is not a change.
      await act(async () => {
        fake.emit('mgen.availability', { state: 'ready', modes: ALL_MODES })
      })
      await publish(fake, { availability: 'ready' })
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)))
    } finally {
      log.stop()
    }
    expect(log.announcements).toHaveLength(1)
    expect(log.announcements[0].politeness).toBe('polite')
  })

  it('MGEN-C-084.6 the Media generation category and the start command and working folder fields are reached and operated by keyboard, each labelled', async () => {
    await openSettings('/settings')
    const user = userEvent.setup()

    const category = focusTarget(await byTestId('settings.category.media_generation'))
    const network = focusTarget(screen.getByTestId('settings.category.network'))
    const visited = await tabUntilFocused(user, category)
    expect(visited.at(-2), 'the stop before Media generation').toBe(network)
    expect(category).toHaveAccessibleName(specText('mgen.settings.title'))
    await user.keyboard('{Enter}')
    expect(await byTestId('mgen.settings.section')).toBeVisible()

    await tabUntilFocused(user, network)
    await user.keyboard(' ')
    expect(await byTestId('settings.comfyui.section')).toBeVisible()
    await tabUntilFocused(user, category)
    await user.keyboard(' ')
    expect(await byTestId('mgen.settings.section')).toBeVisible()

    await tabUntilFocused(user, network)
    await user.keyboard('{Enter}')
    await byTestId('settings.comfyui.section')
    const command = textField('mgen.settings.comfyui_start_command')
    const folder = textField('mgen.settings.comfyui_working_folder')
    await tabUntilFocused(user, command)
    await user.keyboard('comfy-launcher')
    await user.tab()
    expect(document.activeElement, 'Tab from the start command').toBe(folder)
    await user.keyboard('/work/comfy')

    expect(command.value).toBe('comfy-launcher')
    expect(folder.value).toBe('/work/comfy')
    expect(command).toHaveAccessibleName(specText('mgen.settings.comfyui_start_command'))
    expect(folder).toHaveAccessibleName(specText('mgen.settings.comfyui_working_folder'))
    const hint = new RegExp(specText('mgen.settings.comfyui_start_hint').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    expect(command).toHaveAccessibleDescription(hint)
    expect(folder).toHaveAccessibleDescription(hint)
  })

  it('MGEN-C-084.1 an automated accessibility scan of Settings > Media generation reports no violations, not configured and ready', async () => {
    const fake = await openSettings(MEDIA_GENERATION, { scene: { availability: 'not_configured' }, comfyui: { url: '' } })
    await byTestId('mgen.settings.setup.open_settings')
    expect(await accessibilityViolations(screen.getByTestId('mgen.settings.section')), 'not configured').toEqual([])

    await publish(fake, { availability: 'ready' })
    await waitFor(() => expect(screen.queryByTestId('mgen.settings.setup.open_settings')).toBeNull())
    expect(await accessibilityViolations(screen.getByTestId('mgen.settings.section')), 'ready').toEqual([])
  })

  it('MGEN-C-084.6 in a remote browser the read-only start fields are still reached by Tab and expose local_only in their description', async () => {
    await openSettings(NETWORK, { browser: 'remote', comfyui: SAVED_START })
    const user = userEvent.setup()
    await byTestId('settings.comfyui.section')
    await byTestId('mgen.settings.local_only')
    const command = textField('mgen.settings.comfyui_start_command')
    const folder = textField('mgen.settings.comfyui_working_folder')

    await tabUntilFocused(user, command)
    await user.tab()
    expect(document.activeElement, 'Tab from the start command').toBe(folder)
    for (const field of [command, folder]) {
      expect(isReadOnly(field), `${describeElement(field)} is read-only`).toBe(true)
      expect(field).toHaveAccessibleDescription(containing(specText('mgen.settings.local_only')))
    }
    expect(command).toHaveAccessibleName(specText('mgen.settings.comfyui_start_command'))
    expect(folder).toHaveAccessibleName(specText('mgen.settings.comfyui_working_folder'))
  })

  it('MGEN-C-084.6 an automated accessibility scan of the Settings sidebar and the ComfyUI section reports no violations, on this computer and in a remote browser', async () => {
    await openSettings(NETWORK, { comfyui: SAVED_START })
    const section = await byTestId('settings.comfyui.section')
    expect(await accessibilityViolations(screen.getByTestId('settings.sidebar')), 'sidebar').toEqual([])
    expect(await accessibilityViolations(section), 'ComfyUI section on this computer').toEqual([])
    closeApp()
    daemon?.uninstall()
    daemon = undefined

    await openSettings(NETWORK, { browser: 'remote', comfyui: SAVED_START })
    await byTestId('mgen.settings.local_only')
    expect(await accessibilityViolations(screen.getByTestId('settings.comfyui.section')), 'ComfyUI section in a remote browser').toEqual([])
  })
})

describe('Settings > ComfyUI start command and working folder', () => {
  it('MGEN-C-003.7 both fields are shown in the ComfyUI section, empty on a fresh configuration, and saved values are shown unchanged', async () => {
    await openSettings(NETWORK)
    const section = await byTestId('settings.comfyui.section')
    for (const [id, label] of [
      ['mgen.settings.comfyui_start_command', 'mgen.settings.comfyui_start_command'],
      ['mgen.settings.comfyui_working_folder', 'mgen.settings.comfyui_working_folder'],
    ]) {
      expect(within(section).getByTestId(id)).toBeVisible()
      expect(textField(id), `${id} label`).toHaveAccessibleName(specText(label))
      expect(textField(id).value, `${id} on a fresh configuration`).toBe('')
    }
    expect(normalised(within(section).getByTestId('mgen.settings.comfyui_start_hint').textContent ?? '')).toBe(
      specText('mgen.settings.comfyui_start_hint'),
    )
    closeApp()
    daemon?.uninstall()
    daemon = undefined

    // Saved values, with doubled spaces, quotes and a space in the folder path, read back character for character.
    const command = '"/opt/ComfyUI/venv/bin/python"  main.py --listen "127.0.0.1" '
    const folder = '/Users/me/Comfy UI '
    await openSettings(NETWORK, { comfyui: { startCommand: command, workingFolder: folder } })
    await byTestId('settings.comfyui.section')
    expect(textField('mgen.settings.comfyui_start_command').value).toBe(command)
    expect(textField('mgen.settings.comfyui_working_folder').value).toBe(folder)
  })

  it('MGEN-C-003.8 in a remote browser both fields are shown read-only with local_only and cannot be edited; on this computer they can', async () => {
    const remote = await openSettings(NETWORK, { browser: 'remote', comfyui: SAVED_START })
    const user = userEvent.setup()
    const section = await byTestId('settings.comfyui.section')
    const localOnly = await within(section).findByTestId('mgen.settings.local_only', {}, { timeout: 3_000 })
    expect(localOnly).toBeVisible()
    expect(normalised(localOnly.textContent ?? '')).toBe(specText('mgen.settings.local_only'))
    for (const id of START_FIELDS) {
      const field = textField(id)
      expect(isReadOnly(field), `${id} is read-only`).toBe(true)
      await user.click(field)
      await user.keyboard('other-program')
      await user.tab()
      expect(field.value, `${id} after typing`).toBe(id === 'mgen.settings.comfyui_start_command' ? SAVED_START.startCommand : SAVED_START.workingFolder)
    }
    expect(startFieldWrites(remote), 'start field changes sent from the remote browser').toEqual([])
    closeApp()
    remote.uninstall()
    daemon = undefined

    // Control: the same fields on this computer are editable and carry no local-only note.
    await openSettings(NETWORK, { comfyui: SAVED_START })
    await byTestId('settings.comfyui.section')
    expect(screen.queryByTestId('mgen.settings.local_only')).toBeNull()
    for (const id of START_FIELDS) expect(isReadOnly(textField(id)), `${id} on this computer`).toBe(false)
  })
})
