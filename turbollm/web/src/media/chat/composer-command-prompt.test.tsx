// What a typed `/image a red fox` becomes once the chat API reads the composer's send (real-app check of 49eab8c1):
// the fake daemon answers the send with the prompt the daemon's own send route derives from the body the composer
// posted (src/chat/media/domain/send-route.ts, the API's single authority for commands, MGCH-C-020, MGCH-C-103), so
// the card shows what the real app would. The other composer checks hand the fake daemon a fixed prompt and never read
// the body's `output`.
import { closeChatApp } from '../../test/mgch-chat-app'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sendRoute, type SendOutput } from '../../../../src/chat/media/domain/send-route'
import { chatMediaItem, endedJob, installCardRoutes, shownText } from '../../test/mgch-card-scene'
import { type ChatDaemon, type GenerationPartWire, LiveTurn } from '../../test/mgch-chat-daemon'
import { acceptForcedRun, CHAT, findNew, openComposerChat, pressSend, typeInComposer } from '../../test/mgch-composer-driver'
import { chatText } from '../../test/mgch-spec'

vi.setConfig({ testTimeout: 30_000 })

afterEach(closeChatApp)

const TYPED = '/image a red fox'
const PROMPT = 'a red fox'
const PART = 'p1'
const JOB = 'job-1'
const MEDIA = 'm-1'

/** The job prompt the chat API derives from a composer send body, as the daemon's send route reads it. */
function promptTheApiReads(body: Record<string, unknown>): string {
  const output = (body.output ?? 'auto') as SendOutput
  const route = sendRoute({ text: String(body.content ?? '').trim(), output, imageCount: 0, hasMediaGenerate: true })
  if (route.route !== 'forced') throw new Error(`the API does not read ${JSON.stringify(body)} as a forced send: ${route.route}`)
  return route.prompt
}

/** The daemon's side of the forced run: accepted with the API's prompt, then done with one image. */
async function finishForcedRun(daemon: ChatDaemon, turn: LiveTurn, prompt: string): Promise<void> {
  await acceptForcedRun(daemon, turn, { convId: CHAT, userText: TYPED, prompt, mode: 'text_to_image', partId: PART, jobId: JOB })
  const item: GenerationPartWire['mediaItems'][number] = { id: MEDIA, type: 'image', width: 1024, height: 768 }
  daemon.seed(chatMediaItem(MEDIA, { type: 'image', width: 1024, height: 768, prompt }))
  const conversation = daemon.conversations.get(CHAT)
  if (!conversation) throw new Error(`no chat ${CHAT}`)
  conversation.messages = conversation.messages.map((message) =>
    message.generationParts ? { ...message, generationParts: message.generationParts.map((part) => ({ ...part, lastState: 'done', mediaItems: [item] })) } : message,
  )
  await daemon.publishJob(endedJob(JOB, 'done', { mediaIds: [MEDIA] }))
  await turn.push({ seq: 2, event: 'part_done', data: { partId: PART, jobId: JOB, state: 'done', mediaItems: [item] } })
  await turn.end()
}

describe('the prompt of a composer /image send (contract:mgch-forced-commands, composer half)', () => {
  it('MGCH-C-010.1 (web composer body) the card of /image a red fox shows the prompt "a red fox" in its subtitle and image alt text, without /image', async () => {
    const { daemon } = await openComposerChat()
    installCardRoutes(daemon)
    const turn = new LiveTurn()
    daemon.answerNextSend(turn)
    const user = userEvent.setup()

    await typeInComposer(user, TYPED)
    await pressSend(user)
    await waitFor(() => expect(daemon.sends()).toHaveLength(1))
    const [sent] = daemon.sends()
    expect(sent.content, 'the user message goes out as typed (MGCH-C-010.3)').toBe(TYPED)

    await finishForcedRun(daemon, turn, promptTheApiReads(sent))

    const reply = await findNew('chat.message.assistant')
    const card = await waitFor(() => within(reply).getByTestId('mgch.card'))
    await waitFor(() => expect(shownText(within(card).getByTestId('mgch.card.prompt'))).toBe(PROMPT))
    const image = await screen.findByTestId('mgch.result.image', undefined, { timeout: 3_000 })
    const img = image instanceof HTMLImageElement ? image : image.querySelector('img')
    expect(img).toHaveAttribute('alt', chatText('mgch.result.image_alt', { prompt: PROMPT }))
  })
})
