// When the composer may send a forced generation: with the chat model swapped out by the media queue, with no chat
// model loaded at all (owner clarification SF-22, which fixes SB-4), and from a remote browser whose credential lacks
// `media:generate` (checks.md flow:mgch-web-remote-browser, composer half; SF-24 for the panel's open button).
// The real app's chat screen over the fake chat daemon, selected by test ID; expected text from the Strings tables.
import { closeChatApp } from '../../test/mgch-chat-app'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setAuthToken } from '../../lib/api'
import { type ChatDaemon, type ChatDaemonOptions, CHAT_MODEL, LiveTurn } from '../../test/mgch-chat-daemon'
import { composerInput, findNew, openComposerChat, pressSend, requestsOffOrigin, typeInComposer } from '../../test/mgch-composer-driver'
import { focusTarget } from '../../test/mgen-a11y'
import { chatText } from '../../test/mgch-spec'

vi.setConfig({ testTimeout: 30_000 })

afterEach(closeChatApp)

const PERMISSION_DENIED = chatText('mgen.error.permission_denied', { capability: 'media:generate' })

async function openChat(options: ChatDaemonOptions = {}): Promise<ChatDaemon> {
  return (await openComposerChat(options)).daemon
}

/** The model swapped out for a render: the engine is not running, the queue holds the GPU and names the model. */
const SWAPPED_OUT: ChatDaemonOptions = {
  model: null,
  scene: { phase: 'running', hold_reason: 'queue', model: CHAT_MODEL.name, queued: 1, running: { id: 'job-ahead', stage: 'rendering', step: 3, total: 20, percent: 15 } },
}

describe('forced sends without a loaded chat model (SF-22)', () => {
  it('MGCH-C-055.1 (SF-22) with the model swapped out by the queue the composer and Send stay usable and /image a fox is posted', async () => {
    const daemon = await openChat(SWAPPED_OUT)
    daemon.answerNextSend(new LiveTurn())
    const user = userEvent.setup()

    const input = await composerInput()
    await waitFor(() => expect(input).toBeEnabled())
    await user.type(input, '/image a fox')
    expect(focusTarget(await findNew('chat.composer.send'))).toBeEnabled()
    await pressSend(user)

    await waitFor(() => expect(daemon.sends()).toHaveLength(1))
    expect(daemon.sends()[0].content).toBe('/image a fox')
    expect(daemon.sends()[0].requestKey).toEqual(expect.any(String))
  })

  it('MGCH-C-010.1 (SF-22) with no chat model loaded /image a fox is posted while a plain "hello" is not sent', async () => {
    const daemon = await openChat({ model: null })
    daemon.answerNextSend(new LiveTurn())
    const user = userEvent.setup()

    const input = await typeInComposer(user, 'hello{Enter}')
    await waitFor(() => expect(input).toHaveValue('hello'))
    expect(daemon.sends()).toHaveLength(0)

    await user.clear(input)
    await user.type(input, '/image a fox')
    await pressSend(user)

    await waitFor(() => expect(daemon.sends()).toHaveLength(1))
    expect(daemon.sends()[0].content).toBe('/image a fox')
    expect(daemon.sends()[0].requestKey).toEqual(expect.any(String))
  })
})

describe('a remote browser without media:generate (flow:mgch-web-remote-browser, SF-24)', () => {
  it('MGCH-W-003.2 (SF-24) /image a fox is refused with permission_denied, the composer keeps its text, and the panel cannot be opened', async () => {
    setAuthToken('remote_without_media-token')
    const daemon = await openChat({ credential: 'remote_without_media', browser: 'remote' })
    daemon.answerNextSend({ status: 403, body: { error: { code: 'permission_denied', category: 'permission_denied', reason: PERMISSION_DENIED, message: PERMISSION_DENIED } } })
    const user = userEvent.setup()

    const input = await typeInComposer(user, '/image a fox')
    await pressSend(user)

    const notice = await findNew('chat.composer.notice')
    expect(notice).toHaveTextContent(PERMISSION_DENIED)
    expect(input).toHaveValue('/image a fox')
    expect(daemon.sends()).toHaveLength(1)
    expect(screen.queryByTestId('mgch.panel.open'), 'the panel open button is hidden without media:generate').toBeNull()
    expect(requestsOffOrigin(daemon)).toEqual([])
  })
})
