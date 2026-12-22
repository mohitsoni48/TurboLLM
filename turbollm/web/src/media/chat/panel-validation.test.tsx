// The panel checks its fields before sending, shows the daemon's field refusals on the field they name, and sends one
// Generate once (checks.md flow:mgch-panel-validation, flow:mgch-generate-once). The steps range is the selected
// workflow's (1 to 150 in the capabilities fixture, SF-20). The real app's chat screen over the fake chat daemon;
// selected by test ID; expected text from the Strings tables.
import { closeChatApp } from '../../test/mgch-chat-app'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type ChatDaemon, LiveTurn } from '../../test/mgch-chat-daemon'
import {
  acceptForcedRun,
  CHAT,
  chooseFiles,
  expandAdvanced,
  generateAccepted,
  inPanel,
  openComposerChat,
  openPanel,
  panelControl,
  requestsOffOrigin,
  setPanelField,
} from '../../test/mgch-composer-driver'
import { chatPattern, chatText, fixtureFile } from '../../test/mgch-spec'

vi.setConfig({ testTimeout: 40_000 })

afterEach(closeChatApp)

/** Opens the panel (again, when a Generate closed it) with prompt "fox", Advanced expanded and `steps`. */
async function panelWithSteps(user: UserEvent, steps: string): Promise<void> {
  if (!screen.queryByTestId('mgch.panel')) await openPanel(user)
  await setPanelField(user, 'mgch.panel.prompt', 'fox')
  await expandAdvanced(user)
  await setPanelField(user, 'mgch.panel.steps', steps)
}

/** Generate pressed for steps out of range: the steps field shows the field error, and nothing is sent. */
async function expectStepsRefused(user: UserEvent, daemon: ChatDaemon): Promise<void> {
  const sendsBefore = daemon.sends().length
  await user.click(panelControl('mgch.panel.generate'))
  const error = await within(inPanel('mgch.panel.steps')).findByTestId('mgch.panel.field_error', undefined, { timeout: 3_000 })
  expect(error.textContent).toMatch(chatPattern('mgen.error.field_invalid'))
  expect(daemon.sends()).toHaveLength(sendsBefore)
}

describe('field checks before sending (flow:mgch-panel-validation)', () => {
  it('MGCH-C-015.1 with an empty prompt Generate is disabled; a prompt enables it', async () => {
    await openComposerChat()
    const user = userEvent.setup()

    await openPanel(user)

    expect(panelControl('mgch.panel.prompt')).toHaveValue('')
    expect(panelControl('mgch.panel.generate')).toBeDisabled()
    await setPanelField(user, 'mgch.panel.prompt', 'fox')
    expect(panelControl('mgch.panel.generate')).toBeEnabled()
  })

  it('MGCH-C-015.2 (SF-20) steps 0 and 151 show the field error on steps and send nothing; steps 1 and 150 send', async () => {
    const { daemon } = await openComposerChat()
    const user = userEvent.setup()

    await panelWithSteps(user, '0')
    await expectStepsRefused(user, daemon)
    await panelWithSteps(user, '151')
    await expectStepsRefused(user, daemon)
    expect(daemon.sends()).toHaveLength(0)

    await panelWithSteps(user, '1')
    expect((await generateAccepted(user, daemon, 'fox')).steps).toBe(1)
    await panelWithSteps(user, '150')
    expect((await generateAccepted(user, daemon, 'fox')).steps).toBe(150)
    expect(daemon.sends()).toHaveLength(2)
  })

  it('MGCH-C-015.3 an invalid_input refusal naming the input image shows on the input image field, the panel staying open with its values', async () => {
    const reason = chatText('mgen.error.field_invalid', { field: 'input_image', rule: 'not a PNG, JPEG or WebP image' })
    const { daemon } = await openComposerChat()
    daemon.answerNextSend({ status: 400, body: { error: { code: 'invalid_input', category: 'invalid_input', reason, message: reason, fields: [{ field: 'input_image', rule: 'type', reason }] } } })
    const user = userEvent.setup()
    await openPanel(user)
    await setPanelField(user, 'mgch.panel.prompt', 'fox')
    await expandAdvanced(user)
    await setPanelField(user, 'mgch.panel.steps', '20')
    await setPanelField(user, 'mgch.panel.seed', '7')
    await chooseFiles(user, 'mgch.panel.input_add', [fixtureFile('input-gif-named.png')])

    await user.click(panelControl('mgch.panel.generate'))

    const error = await within(inPanel('mgch.panel.input_image')).findByTestId('mgch.panel.field_error', undefined, { timeout: 3_000 })
    expect(error).toHaveTextContent(reason)
    expect(daemon.sends()).toHaveLength(1)
    expect(screen.getByTestId('mgch.panel')).toBeVisible()
    expect(panelControl('mgch.panel.prompt')).toHaveValue('fox')
    expect((panelControl('mgch.panel.steps') as HTMLInputElement).value).toBe('20')
    expect((panelControl('mgch.panel.seed') as HTMLInputElement).value).toBe('7')
  })
})

describe('one Generate makes one send (flow:mgch-generate-once)', () => {
  it('MGCH-C-016.1 a double activation 50 ms apart makes at most two sends with one request key, Generate disabled until the answer', async () => {
    const { daemon, routes } = await openComposerChat()
    const turn = new LiveTurn()
    daemon.answerNextSend(turn)
    daemon.answerNextSend(new LiveTurn())
    const user = userEvent.setup()
    await openPanel(user)
    await setPanelField(user, 'mgch.panel.prompt', 'fox')
    routes.holdSends()

    const generate = panelControl('mgch.panel.generate')
    await user.click(generate)
    await new Promise<void>((resolve) => setTimeout(resolve, 50))
    await user.click(generate)

    await waitFor(() => expect(routes.arrivedSends().length).toBeGreaterThan(0))
    expect(generate, 'Generate stays disabled while the send is unanswered').toBeDisabled()
    const arrived = routes.arrivedSends()
    expect(arrived.length).toBeLessThanOrEqual(2)
    expect(new Set(arrived.map((body) => body.requestKey)).size, 'every send of one Generate carries the same request key').toBe(1)
    expect(arrived[0].requestKey).toEqual(expect.any(String))

    routes.openSendGate()
    await waitFor(() => expect(daemon.sends()).toHaveLength(arrived.length))
    await acceptForcedRun(daemon, turn, { convId: CHAT, userText: 'fox', prompt: 'fox', mode: 'text_to_image', partId: 'p1', jobId: 'job-1' })
    expect(routes.arrivedSends()).toHaveLength(arrived.length)
    expect(requestsOffOrigin(daemon)).toEqual([])
  })
})
