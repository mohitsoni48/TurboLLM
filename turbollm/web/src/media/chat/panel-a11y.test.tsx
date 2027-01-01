// The generation panel with a keyboard and a screen reader (checks.md a11y:mgch-keyboard-and-labels, panel half):
// every panel control is reached by Tab, operated with Enter or Space, and named by its string key's text; Advanced is
// a disclosure exposing its expanded state. The card and result controls of MGCH-C-071.1 are another test file's.
import { closeChatApp } from '../../test/mgch-chat-app'
import { screen, waitFor } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LiveTurn } from '../../test/mgch-chat-daemon'
import { dropFile, expandAdvanced, inPanel, isSelected, openComposerChat, openPanel, panelControl, setPanelField } from '../../test/mgch-composer-driver'
import { accessibilityViolations, describeElement, focusTarget, tabUntilFocused } from '../../test/mgen-a11y'
import { chatText, fixtureFile } from '../../test/mgch-spec'

vi.setConfig({ testTimeout: 60_000 })

afterEach(closeChatApp)

/** Each panel control shown with a prompt typed and Advanced expanded; each is named by its own string key's text. */
const PANEL_CONTROLS = [
  'mgch.panel.mode_image',
  'mgch.panel.mode_video',
  'mgch.panel.prompt',
  'mgch.panel.size',
  'mgch.panel.input_add',
  'mgch.panel.advanced',
  'mgch.panel.seed',
  'mgch.panel.steps',
  'mgch.panel.negative_prompt',
  'mgch.panel.workflow',
  'mgch.panel.generate',
  'mgch.panel.close',
]

/** Whether Tab landing on `focused` reaches `control`: the control itself, or a radio of its group. */
function reaches(focused: Element, control: HTMLElement): boolean {
  if (focused === control) return true
  return control instanceof HTMLInputElement && control.type === 'radio' && focused instanceof HTMLInputElement && focused.type === 'radio' && focused.name === control.name
}

/** Presses Tab from the start of the page until every control was reached; returns the test IDs never reached. */
async function unreachedByTab(user: UserEvent, controls: Map<string, HTMLElement>, limit = 400): Promise<string[]> {
  const active = document.activeElement
  if (active instanceof HTMLElement) active.blur()
  const unreached = new Set(controls.keys())
  for (let press = 0; press < limit && unreached.size > 0; press++) {
    await user.tab()
    const focused = document.activeElement
    for (const id of unreached) if (focused && reaches(focused, controls.get(id) as HTMLElement)) unreached.delete(id)
  }
  return [...unreached]
}

async function openFilledPanel(user: UserEvent): Promise<void> {
  await openPanel(user)
  await setPanelField(user, 'mgch.panel.prompt', 'fox')
  await expandAdvanced(user)
}

describe('panel keyboard and labels (a11y:mgch-keyboard-and-labels)', () => {
  it('MGCH-C-071.1 every panel control is reached by Tab and named by its string key text', async () => {
    await openComposerChat()
    const user = userEvent.setup()
    await openFilledPanel(user)

    const controls = new Map(PANEL_CONTROLS.map((id) => [id, panelControl(id)]))
    for (const [id, control] of controls) expect(control, `${id}: ${describeElement(control)}`).toHaveAccessibleName(chatText(id))
    expect(await unreachedByTab(user, controls)).toEqual([])

    dropFile(screen.getByTestId('mgch.panel'), fixtureFile('input-4x4.png'))
    const remove = await waitFor(() => panelControl('mgch.panel.input_remove'))
    expect(remove).toHaveAccessibleName(chatText('mgch.panel.input_remove'))
    await tabUntilFocused(user, remove, 400)
  })

  it('MGCH-C-071.1 the mode choices, Generate and Close are operated with Space and Enter', async () => {
    const { daemon } = await openComposerChat()
    daemon.answerNextSend(new LiveTurn())
    const user = userEvent.setup()
    await openFilledPanel(user)

    await tabUntilFocused(user, panelControl('mgch.panel.mode_video'), 400)
    await user.keyboard(' ')
    await waitFor(() => expect(isSelected(inPanel('mgch.panel.mode_video'))).toBe(true))
    const length = panelControl('mgch.panel.length')
    expect(length).toHaveAccessibleName(chatText('mgch.panel.length'))
    await tabUntilFocused(user, length, 400)

    await tabUntilFocused(user, panelControl('mgch.panel.mode_image'), 400)
    await user.keyboard('{Enter}')
    await waitFor(() => expect(isSelected(inPanel('mgch.panel.mode_image'))).toBe(true))

    await tabUntilFocused(user, panelControl('mgch.panel.generate'), 400)
    await user.keyboard('{Enter}')
    await waitFor(() => expect(daemon.sends()).toHaveLength(1))

    if (!screen.queryByTestId('mgch.panel')) await openPanel(user)
    await tabUntilFocused(user, panelControl('mgch.panel.close'), 400)
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByTestId('mgch.panel')).toBeNull())
  })

  it('MGCH-C-071.1 an automated accessibility scan of the open panel reports no violations', async () => {
    await openComposerChat()
    const user = userEvent.setup()
    await openFilledPanel(user)

    expect(await accessibilityViolations(screen.getByTestId('mgch.panel'))).toEqual([])
  })

  it('MGCH-C-071.2 the Advanced control is a disclosure whose expanded state reads collapsed, then expanded after Enter', async () => {
    await openComposerChat()
    const user = userEvent.setup()
    await openPanel(user)

    const advanced = focusTarget(inPanel('mgch.panel.advanced'))
    expect(advanced).toHaveAttribute('aria-expanded', 'false')
    expect(advanced).toHaveAccessibleName(chatText('mgch.panel.advanced'))
    await tabUntilFocused(user, advanced, 400)
    await user.keyboard('{Enter}')

    await waitFor(() => expect(panelControl('mgch.panel.advanced')).toHaveAttribute('aria-expanded', 'true'))
    expect(inPanel('mgch.panel.seed')).toBeVisible()
  })
})
