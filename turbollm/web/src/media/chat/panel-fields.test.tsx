// The generation panel's basic fields and its Advanced section (checks.md flow:mgch-panel-basic-fields,
// flow:mgch-panel-advanced). Size presets, the workflow list, the length default and the fields a workflow does not
// use come from the workflows capabilities read (MGWF-C-060, owner clarification SF-20), served here from
// mgch-composer-daemon.ts's fixture: text to image W1 (maps negative prompt) and W2 (does not), two size presets,
// and a video length default of 6 s. The real app's chat screen over the fake chat daemon, selected by test ID.
import { closeChatApp } from '../../test/mgch-chat-app'
import { waitFor, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatDaemon } from '../../test/mgch-chat-daemon'
import { IMAGE_PRESETS, VIDEO_LENGTH, W1, W2, WORKFLOW_CAPABILITIES_PATH } from '../../test/mgch-composer-daemon'
import {
  base64Of,
  base64OfDataUrl,
  choiceValues,
  chooseFiles,
  expandAdvanced,
  generateAccepted,
  inPanel,
  openComposerChat,
  openPanel,
  panelControl,
  setPanelField,
  shownInPanel,
  typeInComposer,
} from '../../test/mgch-composer-driver'
import { chatText, fixtureFile } from '../../test/mgch-spec'

vi.setConfig({ testTimeout: 30_000 })

afterEach(closeChatApp)

const ADVANCED_FIELDS = ['mgch.panel.seed', 'mgch.panel.steps', 'mgch.panel.negative_prompt', 'mgch.panel.workflow']

/** Fails unless the panel part `id` is absent or hidden. */
function expectNotShown(id: string): void {
  const part = shownInPanel(id)
  if (part) expect(part, `${id} is shown`).not.toBeVisible()
}

/** Opens the panel over a composer holding `input-4x4.png` and "fox". */
async function openPanelOverAttachedImage(user: UserEvent): Promise<ChatDaemon> {
  const { daemon } = await openComposerChat()
  await chooseFiles(user, 'chat.composer.attach', [fixtureFile('input-4x4.png')])
  await typeInComposer(user, 'fox')
  await openPanel(user)
  return daemon
}

describe('basic fields (flow:mgch-panel-basic-fields)', () => {
  it('MGCH-C-013.1 (SF-20) in Image mode the panel shows prompt, size with the workflow presets and input image, and no length', async () => {
    const { daemon } = await openComposerChat()
    const user = userEvent.setup()

    await openPanel(user)

    for (const id of ['mgch.panel.prompt', 'mgch.panel.size', 'mgch.panel.input_image']) expect(inPanel(id), id).toBeVisible()
    expectNotShown('mgch.panel.length')
    await waitFor(() => expect(choiceValues(inPanel('mgch.panel.size'))).toEqual(IMAGE_PRESETS.map((preset) => preset.name)))
    expect(daemon.requestsTo('GET', new RegExp(`^${WORKFLOW_CAPABILITIES_PATH}$`)).length).toBeGreaterThan(0)
  })

  it('MGCH-C-013.2 (SF-20) in Video mode the panel shows length, starting at the video workflow default', async () => {
    await openComposerChat()
    const user = userEvent.setup()

    await openPanel(user)
    await user.click(panelControl('mgch.panel.mode_video'))

    await waitFor(() => expect(inPanel('mgch.panel.length')).toBeVisible())
    expect(Number((panelControl('mgch.panel.length') as HTMLInputElement).value)).toBe(VIDEO_LENGTH.default)
  })

  it('MGCH-C-013.3 Generate in Image mode with the input image submits that image as the input (image to image)', async () => {
    const user = userEvent.setup()
    const daemon = await openPanelOverAttachedImage(user)

    const sent = await generateAccepted(user, daemon, 'fox')

    expect(sent.output).toBe('image')
    expect(sent.content).toBe('fox')
    expect(sent.images).toHaveLength(1)
    expect(base64OfDataUrl((sent.images as unknown[])[0])).toBe(await base64Of(fixtureFile('input-4x4.png')))
    expect(sent.requestKey).toEqual(expect.any(String))
  })

  it('MGCH-C-013.3 after input_remove Generate submits no input image (text to image)', async () => {
    const user = userEvent.setup()
    const daemon = await openPanelOverAttachedImage(user)

    await user.click(panelControl('mgch.panel.input_remove'))
    await waitFor(() => expect(shownInPanel('mgch.panel.input_remove')).toBeNull())
    const sent = await generateAccepted(user, daemon, 'fox')

    expect(sent.output).toBe('image')
    expect(sent.content).toBe('fox')
    expect(sent.images ?? []).toEqual([])
    expect(sent.input_image).toBeUndefined()
  })

  it('MGCH-C-013.4 an image attached in the composer is pre-selected as the panel input image', async () => {
    const user = userEvent.setup()
    await openPanelOverAttachedImage(user)

    expect(within(inPanel('mgch.panel.input_image')).getByRole('img')).toBeVisible()
    expect(panelControl('mgch.panel.input_remove')).toHaveAccessibleName(chatText('mgch.panel.input_remove'))
  })
})

describe('Advanced (flow:mgch-panel-advanced)', () => {
  it('MGCH-C-014.1 on opening, Advanced is collapsed and its fields are not shown', async () => {
    await openComposerChat()
    const user = userEvent.setup()

    await openPanel(user)

    expect(panelControl('mgch.panel.advanced')).toHaveAttribute('aria-expanded', 'false')
    for (const id of ADVANCED_FIELDS) expectNotShown(id)
  })

  it('MGCH-C-014.2 (SF-20) expanded, Advanced shows seed (empty reads Random), steps, negative prompt and the mode workflows', async () => {
    await openComposerChat()
    const user = userEvent.setup()

    await openPanel(user)
    await expandAdvanced(user)

    for (const id of ADVANCED_FIELDS) expect(inPanel(id), id).toBeVisible()
    const seed = panelControl('mgch.panel.seed')
    expect((seed as HTMLInputElement).value).toBe('')
    expect(`${seed.getAttribute('placeholder') ?? ''} ${inPanel('mgch.panel.seed').textContent ?? ''}`).toContain(chatText('mgch.panel.seed_random'))
    await waitFor(() => expect(choiceValues(inPanel('mgch.panel.workflow'))).toEqual([W1.id, W2.id]))
    expect(panelControl('mgch.panel.workflow')).toHaveValue(W1.id)
    expect(inPanel('mgch.panel.workflow')).toHaveTextContent(W2.name)
  })

  it('MGCH-C-014.3 (SF-20) with W2, which does not map negative prompt, the field is disabled with the unused text; with W1 it is enabled', async () => {
    await openComposerChat()
    const user = userEvent.setup()
    await openPanel(user)
    await expandAdvanced(user)
    await waitFor(() => expect(choiceValues(inPanel('mgch.panel.workflow'))).toContain(W2.id))

    await user.selectOptions(panelControl('mgch.panel.workflow'), W2.id)

    await waitFor(() => expect(panelControl('mgch.panel.negative_prompt')).toBeDisabled())
    expect(inPanel('mgch.panel.negative_prompt')).toHaveTextContent(chatText('mgch.panel.field_unused'))

    await user.selectOptions(panelControl('mgch.panel.workflow'), W1.id)

    await waitFor(() => expect(panelControl('mgch.panel.negative_prompt')).toBeEnabled())
    expect(inPanel('mgch.panel.negative_prompt')).not.toHaveTextContent(chatText('mgch.panel.field_unused'))
  })

  it('MGCH-C-014.4 a seed of 42 entered in Advanced is the requested seed of the send', async () => {
    const { daemon } = await openComposerChat()
    const user = userEvent.setup()
    await openPanel(user)
    await setPanelField(user, 'mgch.panel.prompt', 'fox')
    await expandAdvanced(user)
    await setPanelField(user, 'mgch.panel.seed', '42')

    const sent = await generateAccepted(user, daemon, 'fox')

    expect(sent.seed).toBe(42)
    expect(sent.content).toBe('fox')
    expect(sent.output).toBe('image')
  })
})
