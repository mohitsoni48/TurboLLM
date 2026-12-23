// flow:chef-availability-surfaces (CHEF-C-081.5, CHEF-C-108), web half: after one `mgen.availability` event the
// header chip's status panel, and the generation panel's setup card show the same availability, all read from the one
// status query the event changes in place. The fake daemon sends the event alone and keeps answering its earlier
// status reads, so a surface that read availability from its own request would show the old state. The page needs no
// change for one owner (plan section 3.10), so this passes on the base and after.
import { closeChatApp } from '../test/mgch-chat-app'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openComposerChat, openPanel, setPanelField } from '../test/mgch-composer-driver'
import { specText } from '../test/mgen-spec-strings'
import { findChip, rendering, textIn } from '../test/mgen-status-surfaces'

vi.setConfig({ testTimeout: 30_000 })

afterEach(closeChatApp)

const STATUS_READS = ['/api/v1/media-generation/status', '/api/v1/media-generation/availability']

describe('flow:chef-availability-surfaces (characterisation)', () => {
  it("CHEF-C-081.5 the page's header chip, status panel and generation panel setup card show the same availability after one event", async () => {
    const { daemon } = await openComposerChat({ scene: { availability: 'unreachable', ...rendering(3, 20, 15) } })
    const user = userEvent.setup()
    const generationPanel = await openPanel(user)
    await setPanelField(user, 'mgch.panel.prompt', 'fox')
    expect(await within(generationPanel).findByTestId('mgch.setup_card')).toBeVisible()
    await user.click(await findChip())
    const statusPanel = await screen.findByTestId('mgen.status.panel', {}, { timeout: 3_000 })
    expect(textIn(statusPanel, 'mgen.status.backend_state')).toBe(specText('mgen.status.backend_state', { state: 'unreachable' }))
    const readsBefore = daemon.requests.filter((r) => STATUS_READS.includes(r.path)).length

    await act(async () => {
      daemon.media.emit('mgen.availability', { state: 'ready', modes: daemon.media.scene.modes })
    })

    await waitFor(() => expect(within(generationPanel).queryByTestId('mgch.setup_card')).toBeNull())
    expect(screen.getByTestId('mgen.status.chip')).toBeVisible()
    expect(textIn(screen.getByTestId('mgen.status.panel'), 'mgen.status.backend_state')).toBe(specText('mgen.status.backend_state', { state: 'ready' }))

    await act(async () => {
      daemon.media.emit('mgen.availability', { state: 'unreachable', modes: [] })
    })

    expect(await within(generationPanel).findByTestId('mgch.setup_card.message')).toBeVisible()
    expect(textIn(screen.getByTestId('mgen.status.panel'), 'mgen.status.backend_state')).toBe(specText('mgen.status.backend_state', { state: 'unreachable' }))
    expect(daemon.requests.filter((r) => STATUS_READS.includes(r.path)).length, 'no surface read availability again').toBe(readsBefore)
  })
})
