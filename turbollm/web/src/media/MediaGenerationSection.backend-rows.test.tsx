// The backend section rows of Settings > Media generation (MGEN-C-009, MGEN-W-001.2), driven through the real App and
// SettingsScreen over the fake daemon, whose status names the backends the daemon's platform offers (`offered`, plan
// section 11.3 H). Selection by test ID only; every expected text comes from common.md's Strings table.
// checks.md: vector mgen_backend_section, flow:mgen-settings-backend-web, flow:mgen-settings-backend-choice and
// a11y:mgen-shares-gpu-description. The row layout (MGEN-C-009.3 boxes, MGEN-C-009.4) needs a real browser:
// e2e/mgen-settings-row-layout.spec.ts.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { focusablesIn, tabUntilFocused } from '../test/mgen-a11y'
import { type RenderedApp, renderApp, shortenElementErrors } from '../test/mgen-app'
import { ALL_MODES, type FakeDaemon, type FakeDaemonOptions, installFakeDaemon } from '../test/mgen-fake-daemon'
import { specText } from '../test/mgen-spec-strings'
import { normalised, waitForEventStream } from '../test/mgen-status-surfaces'
import { caseCriteria, loadVectors, vectorTestName } from '../test/mgen-vectors'

vi.mock('../screens/settings/HardwareSection', () => ({ HardwareSection: () => null }))

shortenElementErrors()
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
/** ARIA roles that choose a value: none of them may stand for the backend on a platform offering one. */
const CHOOSING_ROLES = ['radio', 'radiogroup', 'combobox', 'listbox', 'option', 'switch', 'checkbox', 'menu', 'menuitemradio', 'button']

interface Section {
  offered: string[]
  selected: string
  modes: string[]
}

/** The daemon's platform offers `offered`, `selected` is saved, and the backend reports `modes`. */
function sectionOptions(section: Section, options: FakeDaemonOptions = {}): FakeDaemonOptions {
  return {
    ...options,
    scene: { offered: section.offered, backend: section.selected as 'comfyui' | 'forward', modes: section.modes, ...options.scene },
    settings: { mediaGeneration: { backend: section.selected, sharesGpu: true, linkId: null, blurNsfw: false }, ...options.settings },
  }
}

async function openSection(options: FakeDaemonOptions): Promise<HTMLElement> {
  daemon ??= installFakeDaemon(options)
  app = await renderApp(MEDIA_GENERATION)
  await waitForEventStream(daemon)
  return screen.findByTestId('mgen.settings.section', {}, { timeout: 3_000 })
}

/** The modes line: the visible label, then exactly `modes` by their mode names in the order reported. */
function modesLine(modes: string[]): RegExp {
  const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const [label] = specText('mgen.settings.modes_line', { modes: '\u0000' }).split('\u0000')
  const names = modes.map((mode) => literal(specText(`mgen.mode.${mode}`)))
  return new RegExp(`^${literal(label)}${names.join('(?:,\\s*|\\s+and\\s+|,\\s+and\\s+)')}\\.?$`)
}

/** Every form control inside `container`, and every element with a choosing ARIA role. */
function choosingControls(container: Element): Element[] {
  return [...container.querySelectorAll('input, select, button, [role]')].filter(
    (element) => element.matches('input, select, button') || CHOOSING_ROLES.includes(element.getAttribute('role') ?? ''),
  )
}

function isChecked(element: Element): boolean {
  const control = element.matches('input') ? element : (element.querySelector('input[type="radio"]') ?? element)
  if (control instanceof HTMLInputElement) return control.checked
  return control.getAttribute('aria-checked') === 'true' || control.getAttribute('aria-selected') === 'true'
}

const BACKEND_NAME: Record<string, string> = { comfyui: 'mgen.settings.backend_comfyui', forward: 'mgen.settings.backend_forward' }

interface Expected {
  backend_row: {
    title: string
    backend: string | null
    choice: { label: string; options: { backend: string; selected: boolean }[] } | null
    description: { label: string; modes: string[] }
  }
  shares_gpu_row: { title: string; description: string; control: string }
}

const vectors = loadVectors<Section, Expected>('mgen_backend_section')

describe('Settings > Media generation backend section rows', () => {
  for (const entry of vectors.cases) {
    it(vectorTestName(vectors, entry), async () => {
      const criteria = caseCriteria(vectors, entry)
      const section = await openSection(sectionOptions(entry.input, { scene: entry.input.selected === 'forward' ? { link: { machine: 'studio-pc', state: 'connected' } } : {} }))
      const expected = entry.expect.backend_row

      if (expected.choice === null) {
        const row = within(section).getByTestId('mgen.settings.backend_row')
        expect(normalised(within(row).getByTestId('mgen.settings.backend_row.title').textContent ?? ''), criteria).toBe(
          specText('mgen.settings.backend_line', { backend: specText(expected.backend ?? '') }),
        )
        expect(within(section).queryByTestId('mgen.settings.backend'), `${criteria}: a backend choice on a platform offering one`).toBeNull()
        expect(choosingControls(row), `${criteria}: a control in the read-only backend row`).toEqual([])
        expect(normalised(within(row).getByTestId('mgen.settings.modes').textContent ?? ''), criteria).toMatch(modesLine(entry.input.modes))
      } else {
        const choice = within(section).getByTestId('mgen.settings.backend')
        expect(choice, criteria).toHaveAccessibleName(specText(expected.choice.label))
        const options = expected.choice.options.map((option, index) => {
          const id = entry.input.offered[index]
          const element = within(choice).getByTestId(`mgen.settings.backend.option.${id}`)
          expect(normalised(element.textContent ?? ''), `${criteria}: option ${id}`).toContain(specText(option.backend))
          return isChecked(element)
        })
        expect(options, `${criteria}: the marked option`).toEqual(expected.choice.options.map((option) => option.selected))
        expect(within(section).queryByText(specText('mgen.settings.backend_line', { backend: specText(BACKEND_NAME[entry.input.selected]) })), `${criteria}: a read-only backend line beside the choice`).toBeNull()
        expect(normalised(within(section).getByTestId('mgen.settings.modes').textContent ?? ''), criteria).toMatch(modesLine(entry.input.modes))
      }

      const sharesRow = within(section).getByTestId('mgen.settings.shares_gpu_row')
      expect(normalised(sharesRow.textContent ?? ''), criteria).toContain(specText(entry.expect.shares_gpu_row.title))
      expect(normalised(within(sharesRow).getByTestId('mgen.settings.shares_gpu_row.description').textContent ?? ''), criteria).toBe(
        specText(entry.expect.shares_gpu_row.description),
      )
      const checkbox = within(sharesRow).getByTestId('mgen.settings.shares_gpu')
      expect(checkbox.matches('input[type="checkbox"]') || checkbox.getAttribute('role') === 'checkbox', `${criteria}: the shares GPU control is a checkbox`).toBe(true)
    })
  }

  for (const browser of ['this_computer', 'remote'] as const) {
    it(`MGEN-W-001.2 MGEN-C-009.1 on a desktop daemon (${browser} browser) the backend is a read-only row naming ComfyUI with no backend-choosing control and no Tab stop`, async () => {
      const section = await openSection(sectionOptions({ offered: ['comfyui'], selected: 'comfyui', modes: ALL_MODES }, { browser }))

      const row = within(section).getByTestId('mgen.settings.backend_row')
      expect(normalised(within(row).getByTestId('mgen.settings.backend_row.title').textContent ?? '')).toBe(
        specText('mgen.settings.backend_line', { backend: specText('mgen.settings.backend_comfyui') }),
      )
      for (const role of ['radio', 'radiogroup', 'combobox', 'listbox', 'switch']) expect(within(row).queryAllByRole(role), role).toEqual([])
      expect(focusablesIn(row), 'Tab stops in the backend row').toEqual([])
      for (const id of ['mgen.settings.backend', 'mgen.settings.backend.option.comfyui', 'mgen.settings.backend.option.forward']) {
        expect(screen.queryByTestId(id), id).toBeNull()
      }
    })
  }

  it('MGEN-C-009.2 the backend row\'s description is the modes line with the four mode names; a backend reporting two lists exactly those two', async () => {
    const section = await openSection(sectionOptions({ offered: ['comfyui'], selected: 'comfyui', modes: ALL_MODES }))
    const row = within(section).getByTestId('mgen.settings.backend_row')
    expect(normalised(within(row).getByTestId('mgen.settings.modes').textContent ?? '')).toMatch(modesLine(ALL_MODES))
    closeApp()
    daemon?.uninstall()
    daemon = undefined

    const two = await openSection(sectionOptions({ offered: ['comfyui'], selected: 'comfyui', modes: ['text_to_image', 'image_to_video'] }))
    const reported = normalised(within(within(two).getByTestId('mgen.settings.backend_row')).getByTestId('mgen.settings.modes').textContent ?? '')
    expect(reported).toMatch(modesLine(['text_to_image', 'image_to_video']))
    expect(reported).not.toContain(specText('mgen.mode.text_to_video'))
    expect(reported).not.toContain(specText('mgen.mode.image_to_image'))
  })

  it('MGEN-C-009.5 the shares GPU checkbox, reached by Tab, is named by its title and described by the hint; Space toggles and saves it', async () => {
    const fake = (daemon = installFakeDaemon(sectionOptions({ offered: ['comfyui'], selected: 'comfyui', modes: ALL_MODES })))
    await openSection({})
    const user = userEvent.setup()

    const checkbox = screen.getByTestId('mgen.settings.shares_gpu')
    await tabUntilFocused(user, checkbox)
    expect(checkbox).toHaveAccessibleName(specText('mgen.settings.shares_gpu'))
    expect(checkbox).toHaveAccessibleDescription(specText('mgen.settings.shares_gpu_hint'))
    const describedBy = (checkbox.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean)
    const description = screen.getByTestId('mgen.settings.shares_gpu_row.description')
    expect(describedBy, 'the description relation names the visible description').toContain(description.id)
    expect(description).toBeVisible()

    const before = isChecked(checkbox)
    await user.keyboard(' ')
    await waitFor(() => expect(isChecked(checkbox)).toBe(!before))
    await waitFor(() => expect((fake.settings.mediaGeneration as { sharesGpu?: unknown }).sharesGpu).toBe(!before))
  })

  it('MGEN-C-009.6 with two backends offered the section shows a choice labelled Backend with the selected one marked, and choosing the other saves it across a page reload', async () => {
    const fake = (daemon = installFakeDaemon(sectionOptions({ offered: ['comfyui', 'forward'], selected: 'comfyui', modes: ALL_MODES })))
    const section = await openSection({})
    const user = userEvent.setup()

    const choice = within(section).getByTestId('mgen.settings.backend')
    expect(choice).toHaveAccessibleName(specText('mgen.settings.backend'))
    expect(normalised(choice.textContent ?? '')).toContain(specText('mgen.settings.backend'))
    expect(isChecked(within(choice).getByTestId('mgen.settings.backend.option.comfyui'))).toBe(true)
    expect(isChecked(within(choice).getByTestId('mgen.settings.backend.option.forward'))).toBe(false)
    expect(within(section).queryByTestId('mgen.settings.backend_row.title')?.textContent ?? '').not.toContain(
      specText('mgen.settings.backend_line', { backend: specText('mgen.settings.backend_comfyui') }),
    )

    await user.click(within(choice).getByTestId('mgen.settings.backend.option.forward'))
    await waitFor(() => expect((fake.settings.mediaGeneration as { backend?: unknown }).backend).toBe('forward'))
    closeApp()
    const reloaded = await openSection({})
    const marked = within(reloaded).getByTestId('mgen.settings.backend')
    expect(isChecked(within(marked).getByTestId('mgen.settings.backend.option.forward')), 'forwarding is marked after the reload').toBe(true)
    expect(isChecked(within(marked).getByTestId('mgen.settings.backend.option.comfyui'))).toBe(false)
    closeApp()
    fake.uninstall()
    daemon = undefined

    // Negative: back to one backend, the choice is gone and the read-only line is shown.
    const single = await openSection(sectionOptions({ offered: ['comfyui'], selected: 'comfyui', modes: ALL_MODES }))
    expect(within(single).queryByTestId('mgen.settings.backend')).toBeNull()
    expect(within(single).getByTestId('mgen.settings.backend_row.title')).toBeVisible()
  })
})
