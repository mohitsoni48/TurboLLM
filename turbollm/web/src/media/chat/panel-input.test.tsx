// How the panel gets its input image besides the composer's attachment: "Use as input" on an image result, and an
// image file dropped on or pasted into the open panel (checks.md flow:mgch-use-as-input, flow:mgch-web-drop-paste).
// The real app's chat screen over the fake chat daemon; selected by test ID. A dropped or pasted file is sent as
// `images: [<data URL>]`; a result used as input as `input_image: 'media:<id>'`.
import { closeChatApp } from '../../test/mgch-chat-app'
import { waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type ChatDaemon, jobSnapshot, type MessageWire, messageWire } from '../../test/mgch-chat-daemon'
import {
  base64Of,
  base64OfDataUrl,
  CHAT,
  dropFile,
  findNew,
  generateAccepted,
  inPanel,
  openComposerChat,
  openPanel,
  panelControl,
  pasteFile,
  requestsOffOrigin,
  setPanelField,
} from '../../test/mgch-composer-driver'
import { fixtureFile } from '../../test/mgch-spec'

vi.setConfig({ testTimeout: 30_000 })

afterEach(closeChatApp)

/** A chat whose reply holds a done image result `g1` of prompt "a red fox". */
function chatWithImageResult(): MessageWire[] {
  return [
    messageWire(CHAT, 'u1', 1, 'user', '/image a red fox'),
    messageWire(CHAT, 'a1', 2, 'assistant', '', {
      generationParts: [
        {
          partId: 'p1',
          origin: 'forced',
          kind: 'owning',
          jobId: 'job-1',
          lastState: 'done',
          requested: { mode: 'text_to_image', prompt: 'a red fox' },
          mediaItems: [{ id: 'g1', type: 'image', width: 4, height: 4 }],
        },
      ],
    }),
  ]
}

function addImageResultRecords(daemon: ChatDaemon): void {
  daemon.jobs.set('job-1', jobSnapshot('job-1', { state: 'done', stage: null, percent: 100, media_ids: ['g1'] }))
  daemon.media_items.set('g1', { id: 'g1', type: 'image', width: 4, height: 4, prompt: 'a red fox', origin: { kind: 'chat', conversation: CHAT, message: 'a1' } })
}

/** The images shown in the panel's input image field. */
function inputPreviews(): HTMLElement[] {
  return within(inPanel('mgch.panel.input_image')).queryAllByRole('img')
}

describe('Use as input (flow:mgch-use-as-input)', () => {
  it('MGCH-C-017.1 Use as input on image result g1 opens the panel with g1 as input and its prompt; Generate sends input_image media:g1', async () => {
    const { daemon } = await openComposerChat({}, chatWithImageResult())
    addImageResultRecords(daemon)
    const user = userEvent.setup()

    await user.click(await findNew('mgch.result.use_as_input'))

    await findNew('mgch.panel')
    expect(panelControl('mgch.panel.prompt')).toHaveValue('a red fox')
    expect(inPanel('mgch.panel.input_image').innerHTML, 'the input preview names media item g1').toMatch(/\bg1\b/)
    const sent = await generateAccepted(user, daemon, 'a red fox', 'image_to_image')
    expect(sent.input_image).toBe('media:g1')
    expect(sent.output).toBe('image')
    expect(sent.content).toBe('a red fox')
    expect(sent.images ?? []).toEqual([])
  })
})

describe('dropping and pasting an image into the panel (flow:mgch-web-drop-paste)', () => {
  it('MGCH-W-002.1 a PNG dropped on the open panel becomes its input image and Generate sends it as the input', async () => {
    const { daemon } = await openComposerChat()
    const user = userEvent.setup()
    const panel = await openPanel(user)
    await setPanelField(user, 'mgch.panel.prompt', 'fox')

    dropFile(panel, fixtureFile('input-4x4.png'))

    await waitFor(() => expect(inputPreviews()).toHaveLength(1))
    const sent = await generateAccepted(user, daemon, 'fox', 'image_to_image')
    expect(sent.output).toBe('image')
    expect(sent.images).toHaveLength(1)
    expect(base64OfDataUrl((sent.images as unknown[])[0])).toBe(await base64Of(fixtureFile('input-4x4.png')))
    expect(requestsOffOrigin(daemon)).toEqual([])
  })

  it('MGCH-W-002.2 a second image pasted into the panel replaces the dropped one: one input image shown, its bytes sent', async () => {
    const { daemon } = await openComposerChat()
    const user = userEvent.setup()
    const panel = await openPanel(user)
    await setPanelField(user, 'mgch.panel.prompt', 'fox')
    dropFile(panel, fixtureFile('input-4x4.png'))
    await waitFor(() => expect(inputPreviews()).toHaveLength(1))
    const dropped = inputPreviews()[0].getAttribute('src')

    pasteFile(panel, fixtureFile('input-second.png'))

    await waitFor(() => expect(inputPreviews()[0]?.getAttribute('src')).not.toBe(dropped))
    expect(inputPreviews()).toHaveLength(1)
    const sent = await generateAccepted(user, daemon, 'fox', 'image_to_image')
    expect(sent.images).toHaveLength(1)
    expect(base64OfDataUrl((sent.images as unknown[])[0])).toBe(await base64Of(fixtureFile('input-second.png')))
  })
})
