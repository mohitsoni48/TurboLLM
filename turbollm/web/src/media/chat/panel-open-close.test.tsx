// The generation panel opened from the composer and closed again, and the setup card it shows while the backend is
// not usable, following availability changes while it stays open (checks.md flow:mgch-panel-open-close,
// flow:mgch-panel-availability). The real app's chat screen over the fake chat daemon; the panel reads the parent's
// availability and its `mgen.availability` events. Selected by test ID; expected text from the Strings tables.
import { closeChatApp } from '../../test/mgch-chat-app'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { findNew, inPanel, isSelected, openComposerChat, openPanel, panelControl, setPanelField, typeInComposer } from '../../test/mgch-composer-driver'
import { focusTarget } from '../../test/mgen-a11y'
import { chatText } from '../../test/mgch-spec'

vi.setConfig({ testTimeout: 30_000 })

afterEach(closeChatApp)

const COMPOSER_TEXT = 'a lighthouse at night'

describe('opening and closing the generation panel (flow:mgch-panel-open-close)', () => {
  it('MGCH-C-012.1 the open control opens the panel with Image selected and the composer text as its prompt', async () => {
    await openComposerChat()
    const user = userEvent.setup()
    await typeInComposer(user, COMPOSER_TEXT)

    expect(focusTarget(await findNew('mgch.panel.open'))).toHaveAccessibleName(chatText('mgch.panel.open'))
    await openPanel(user)

    expect(isSelected(inPanel('mgch.panel.mode_image'))).toBe(true)
    expect(isSelected(inPanel('mgch.panel.mode_video'))).toBe(false)
    expect(panelControl('mgch.panel.prompt')).toHaveValue(COMPOSER_TEXT)
  })

  it('MGCH-C-012.2 closing the panel leaves the composer text unchanged', async () => {
    await openComposerChat()
    const user = userEvent.setup()
    const composer = await typeInComposer(user, COMPOSER_TEXT)

    await openPanel(user)
    await user.click(panelControl('mgch.panel.close'))

    await waitFor(() => expect(screen.queryByTestId('mgch.panel')).toBeNull())
    expect(composer).toHaveValue(COMPOSER_TEXT)
  })

  it('MGCH-C-012.2 negative: an edit to the panel prompt before closing does not change the composer text', async () => {
    await openComposerChat()
    const user = userEvent.setup()
    const composer = await typeInComposer(user, COMPOSER_TEXT)

    await openPanel(user)
    await setPanelField(user, 'mgch.panel.prompt', 'a harbour at dawn')
    expect(composer).toHaveValue(COMPOSER_TEXT)
    await user.click(panelControl('mgch.panel.close'))

    await waitFor(() => expect(screen.queryByTestId('mgch.panel')).toBeNull())
    expect(composer).toHaveValue(COMPOSER_TEXT)
  })
})

describe('the panel follows availability (flow:mgch-panel-availability)', () => {
  async function openPanelWithPrompt(availability: string): Promise<{ panel: HTMLElement; apply: (state: string) => Promise<void> }> {
    const { daemon } = await openComposerChat({ scene: { availability } })
    const user = userEvent.setup()
    const panel = await openPanel(user)
    await setPanelField(user, 'mgch.panel.prompt', 'fox')
    const apply = async (state: string) => {
      await act(async () => {
        daemon.media.apply({ availability: state })
      })
    }
    return { panel, apply }
  }

  it('MGCH-C-041.1 with availability not_configured the panel shows the setup card and Generate is disabled', async () => {
    const { panel } = await openPanelWithPrompt('not_configured')

    expect(await within(panel).findByTestId('mgch.setup_card')).toBeVisible()
    expect(panelControl('mgch.panel.generate')).toBeDisabled()
  })

  it('MGCH-C-041.1 negative: with availability unreachable the panel shows the setup card and Generate is disabled', async () => {
    const { panel } = await openPanelWithPrompt('unreachable')

    expect(await within(panel).findByTestId('mgch.setup_card')).toBeVisible()
    expect(panelControl('mgch.panel.generate')).toBeDisabled()
  })

  it('MGCH-C-041.2 with availability stopped_startable Generate is enabled and no setup card is shown', async () => {
    const { panel } = await openPanelWithPrompt('stopped_startable')

    await waitFor(() => expect(panelControl('mgch.panel.generate')).toBeEnabled())
    expect(within(panel).queryByTestId('mgch.setup_card')).toBeNull()
  })

  it('MGCH-C-041.3 when availability becomes ready while the panel is open the setup card goes and Generate is enabled, without reopening', async () => {
    const { panel, apply } = await openPanelWithPrompt('not_configured')
    await within(panel).findByTestId('mgch.setup_card')
    expect(panelControl('mgch.panel.generate')).toBeDisabled()

    await apply('ready')

    await waitFor(() => expect(within(panel).queryByTestId('mgch.setup_card')).toBeNull())
    expect(panelControl('mgch.panel.generate')).toBeEnabled()
    expect(screen.getByTestId('mgch.panel'), 'the same panel stays open').toBe(panel)
    expect(panelControl('mgch.panel.prompt')).toHaveValue('fox')
  })
})
