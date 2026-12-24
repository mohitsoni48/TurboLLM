// The composer's /image and /video commands, their suggestions and checks, and the skills they take precedence over,
// in the real app's chat screen over the fake chat daemon (checks.md contract:mgch-forced-commands, composer half;
// flow:mgch-command-suggestions; flow:mgch-reserved-skill-mention). Elements are selected by test ID; expected text
// comes from the spec's Strings tables. The characterisation tests pin today's skill behaviour the seam plan keeps
// (section 7, R5) and select the composer the way it is reachable today, since it has no test IDs yet.
import { closeChatApp } from '../../test/mgch-chat-app'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type ChatDaemon, type ChatDaemonOptions, LiveTurn } from '../../test/mgch-chat-daemon'
import { acceptForcedRun, CHAT, chooseFiles, findNew, openComposerChat, pressSend, requestsOffOrigin, typeInComposer } from '../../test/mgch-composer-driver'
import { chatText, fixtureFile } from '../../test/mgch-spec'

vi.setConfig({ testTimeout: 30_000 })

afterEach(closeChatApp)


async function openChat(options: ChatDaemonOptions = {}): Promise<ChatDaemon> {
  return (await openComposerChat(options)).daemon
}

function skill(id: string, instructions = `Use ${id}.`) {
  return { id, name: id, description: `The ${id} skill`, instructions }
}

/** The skill IDs every composer update of the chat turned on. */
function skillsTurnedOn(daemon: ChatDaemon): string[] {
  return daemon.requestsTo('PATCH', /^\/api\/v1\/conversations\/c1$/).flatMap((request) => ((request.body as { skillIds?: string[] } | null)?.skillIds ?? []))
}

/** A model's text reply to a plain send. */
async function answerWithText(turn: LiveTurn, text: string): Promise<void> {
  await turn.push({ seq: 0, event: 'meta', data: { userMessageId: 'user-plain', assistantMessageId: 'reply-plain' } }, { seq: 1, event: 'delta', data: { delta: text } })
}

/** The composer's text box as it is reachable today: the chat screen's only text area. */
async function todaysComposer(): Promise<HTMLTextAreaElement> {
  const composer = await waitFor(() => {
    const areas = document.querySelectorAll<HTMLTextAreaElement>('main textarea')
    expect(areas).toHaveLength(1)
    expect(areas[0]).toBeEnabled()
    return areas[0]
  })
  return composer
}

/** The leading token of each entry of the open suggestion list, in the order shown. */
function suggestionEntries(): string[] {
  const list = screen.getByTestId('chat.composer.suggestions')
  return [...list.querySelectorAll('[data-testid^="chat.composer.suggestion."]')].map((entry) => /[/@][a-z0-9-]+/.exec(entry.textContent ?? '')?.[0] ?? '')
}

describe('composer /image and /video commands (contract:mgch-forced-commands, composer half)', () => {
  it('MGCH-C-010.1 the composer posts /image a red fox exactly as typed, with a request key, and turns on no skill', async () => {
    const daemon = await openChat()
    daemon.answerNextSend(new LiveTurn())
    const user = userEvent.setup()

    await typeInComposer(user, '/image a red fox')
    await pressSend(user)

    await waitFor(() => expect(daemon.sends()).toHaveLength(1))
    const [sent] = daemon.sends()
    expect(sent.content).toBe('/image a red fox')
    expect(sent.requestKey, 'a forced send carries a request key').toEqual(expect.any(String))
    expect(String(sent.requestKey)).not.toBe('')
    expect(skillsTurnedOn(daemon)).toEqual([])
    expect(requestsOffOrigin(daemon)).toEqual([])
  })

  it('MGCH-C-010.3 the reply to a composer /image a red fox shows one generation card and no text, under the user message as typed', async () => {
    const daemon = await openChat()
    const turn = new LiveTurn()
    daemon.answerNextSend(turn)
    const user = userEvent.setup()

    await typeInComposer(user, '/image a red fox')
    await pressSend(user)
    await waitFor(() => expect(daemon.sends()).toHaveLength(1))
    await acceptForcedRun(daemon, turn, { convId: CHAT, userText: '/image a red fox', prompt: 'a red fox', mode: 'text_to_image', partId: 'p1', jobId: 'job-1' })

    const reply = await findNew('chat.message.assistant')
    await waitFor(() => expect(within(reply).getAllByTestId('mgch.card')).toHaveLength(1))
    expect(within(reply).queryByTestId('chat.reply.text')).toBeNull()
    expect(screen.getByTestId('chat.message.user')).toHaveTextContent('/image a red fox')
  })

  it('MGCH-C-010.4 please /image a fox, with the command not at the start, is sent as plain text for the model', async () => {
    const daemon = await openChat()
    const turn = new LiveTurn()
    daemon.answerNextSend(turn)
    const user = userEvent.setup()

    await typeInComposer(user, 'please /image a fox')
    await pressSend(user)
    await waitFor(() => expect(daemon.sends()).toHaveLength(1))
    await answerWithText(turn, 'A fox.')

    const [sent] = daemon.sends()
    expect(sent.content).toBe('please /image a fox')
    expect(sent.output ?? 'auto').toBe('auto')
    expect(screen.queryByTestId('chat.composer.notice')).toBeNull()
  })

  it('MGCH-C-010.5 with a skill whose ID is image, the composer posts /image a red fox as typed and turns the skill on nowhere', async () => {
    const daemon = await openChat({ skills: [skill('image', 'Describe images in detail.'), skill('wan')] })
    daemon.answerNextSend(new LiveTurn())
    const user = userEvent.setup()

    await typeInComposer(user, '/image a red fox')
    await pressSend(user)

    await waitFor(() => expect(daemon.sends()).toHaveLength(1))
    const [sent] = daemon.sends()
    expect(sent.content).toBe('/image a red fox')
    expect(sent.requestKey).toEqual(expect.any(String))
    expect(skillsTurnedOn(daemon)).not.toContain('image')
    expect(daemon.conversations.get(CHAT)?.skillIds).toEqual([])
  })

  it('MGCH-C-010.5 characterisation: /wan a short clip still turns skill wan on and sends "a short clip" (vector lt-004)', async () => {
    const daemon = await openChat({ skills: [skill('image'), skill('wan')] })
    const turn = new LiveTurn()
    daemon.answerNextSend(turn)
    const user = userEvent.setup()

    await user.type(await todaysComposer(), '/wan a short clip{Enter}')
    await answerWithText(turn, 'Done.')

    await waitFor(() => expect(daemon.sends()).toHaveLength(1))
    expect(daemon.sends()[0].content).toBe('a short clip')
    expect(skillsTurnedOn(daemon)).toEqual(['wan'])
  })

  it('MGCH-C-018.3 characterisation: an @image mention turns skill image on and stays in the text (vector lt-003)', async () => {
    const daemon = await openChat({ skills: [skill('image', 'Describe images in detail.')] })
    const turn = new LiveTurn()
    daemon.answerNextSend(turn)
    const user = userEvent.setup()

    await user.type(await todaysComposer(), '@image describe this photo{Enter}')
    await answerWithText(turn, 'A photo.')

    await waitFor(() => expect(daemon.sends()).toHaveLength(1))
    expect(daemon.sends()[0].content).toBe('@image describe this photo')
    expect(skillsTurnedOn(daemon)).toEqual(['image'])
  })
})

describe('composer command suggestions and checks (flow:mgch-command-suggestions)', () => {
  it('MGCH-C-011.1 typing / shows /image and /video with their hints, and choosing /image leaves "/image " in the composer', async () => {
    await openChat()
    const user = userEvent.setup()

    const input = await typeInComposer(user, '/')

    const list = await findNew('chat.composer.suggestions')
    const image = within(list).getByTestId('chat.composer.suggestion.image')
    const video = within(list).getByTestId('chat.composer.suggestion.video')
    expect(image).toHaveTextContent(chatText('mgch.command.image'))
    expect(image).toHaveTextContent(chatText('mgch.command.image_hint'))
    expect(video).toHaveTextContent(chatText('mgch.command.video'))
    expect(video).toHaveTextContent(chatText('mgch.command.video_hint'))
    await user.click(image)
    expect(input).toHaveValue('/image ')
  })

  it('MGCH-C-011.2 /image alone sends nothing and the notice asks for a prompt after /image', async () => {
    const daemon = await openChat()
    const user = userEvent.setup()

    await typeInComposer(user, '/image')
    await pressSend(user)

    const notice = await findNew('chat.composer.notice')
    expect(notice).toHaveTextContent(chatText('mgch.command.needs_prompt', { command: '/image' }))
    expect(daemon.sends()).toHaveLength(0)
  })

  // Typing `/image` leaves the suggestion list open on the `/image` entry, so Enter reaches the list before the
  // composer. The real-app run of 4ad434a5 (step2.log) pressed Enter there: the list closed, no notice, nothing sent.
  it('MGCH-C-011.2 /image alone sent with Enter while the suggestion list is open sends nothing and shows the needs-prompt notice', async () => {
    const daemon = await openChat()
    const user = userEvent.setup()

    await typeInComposer(user, '/image')
    expect(await findNew('chat.composer.suggestions'), 'the suggestion list is open on /image').toBeVisible()
    await user.keyboard('{Enter}')

    const notice = await findNew('chat.composer.notice')
    expect(notice).toHaveTextContent(chatText('mgch.command.needs_prompt', { command: '/image' }))
    expect(daemon.sends()).toHaveLength(0)
  })

  it('MGCH-C-011.3 /image a fox with two attached images sends nothing and shows the one-image notice', async () => {
    const daemon = await openChat()
    const user = userEvent.setup()

    await chooseFiles(user, 'chat.composer.attach', [fixtureFile('input-4x4.png'), fixtureFile('input-second.png')])
    await typeInComposer(user, '/image a fox')
    await pressSend(user)

    const notice = await findNew('chat.composer.notice')
    expect(notice).toHaveTextContent(chatText('mgch.input.one_image'))
    expect(daemon.sends()).toHaveLength(0)
  })

  it('MGCH-C-011.3 boundary: /image a fox with one attached image is sent with that image (vector cc-004)', async () => {
    const daemon = await openChat()
    daemon.answerNextSend(new LiveTurn())
    const user = userEvent.setup()

    await chooseFiles(user, 'chat.composer.attach', [fixtureFile('input-4x4.png')])
    await typeInComposer(user, '/image a fox')
    await pressSend(user)

    await waitFor(() => expect(daemon.sends()).toHaveLength(1))
    const [sent] = daemon.sends()
    expect(sent.content).toBe('/image a fox')
    expect(sent.images).toEqual([expect.stringMatching(/^data:image\/png;base64,/)])
    expect(screen.queryByTestId('chat.composer.notice')).toBeNull()
  })

  it('MGCH-C-011.4 with skills code-review, wan and video, / lists /image, /video, /code-review, /wan in that order, again after closing and reopening', async () => {
    await openChat({ skills: [skill('code-review'), skill('video'), skill('wan')] })
    const user = userEvent.setup()

    const input = await typeInComposer(user, '/')
    await findNew('chat.composer.suggestions')
    expect(suggestionEntries()).toEqual(['/image', '/video', '/code-review', '/wan'])
    expect(within(screen.getByTestId('chat.composer.suggestions')).getAllByTestId('chat.composer.suggestion.skill')).toHaveLength(2)

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByTestId('chat.composer.suggestions')).toBeNull())
    await user.clear(input)
    await user.type(input, '/')
    await findNew('chat.composer.suggestions')
    expect(suggestionEntries()).toEqual(['/image', '/video', '/code-review', '/wan'])
  })
})

describe('a skill with a reserved ID is reached with @ (flow:mgch-reserved-skill-mention)', () => {
  it('MGCH-C-018.3 typing @ offers @image; choosing it and sending turns skill image on and posts "@image describe this photo"', async () => {
    const daemon = await openChat({ skills: [skill('image', 'Describe images in detail.')] })
    const turn = new LiveTurn()
    daemon.answerNextSend(turn)
    const user = userEvent.setup()

    const input = await typeInComposer(user, '@')
    const list = await findNew('chat.composer.suggestions')
    const entry = within(list)
      .getAllByTestId('chat.composer.suggestion.skill')
      .find((candidate) => candidate.textContent?.includes('@image'))
    expect(entry, 'the @ list offers @image').toBeDefined()
    await user.click(entry as HTMLElement)
    await user.type(input, 'describe this photo')
    await pressSend(user)
    await answerWithText(turn, 'A photo.')

    await waitFor(() => expect(daemon.sends()).toHaveLength(1))
    expect(daemon.sends()[0].content).toBe('@image describe this photo')
    expect(skillsTurnedOn(daemon)).toContain('image')
  })

  it('MGCH-C-018.3 negative: with skill image, / offers the /image command and no /image skill entry (vector sl-003)', async () => {
    await openChat({ skills: [skill('image'), skill('imagine')] })
    const user = userEvent.setup()

    await typeInComposer(user, '/')

    const list = await findNew('chat.composer.suggestions')
    expect(within(list).getByTestId('chat.composer.suggestion.image')).toHaveTextContent(chatText('mgch.command.image'))
    const skillEntries = within(list).queryAllByTestId('chat.composer.suggestion.skill').map((entry) => /\/[a-z0-9-]+/.exec(entry.textContent ?? '')?.[0])
    expect(skillEntries).toEqual(['/imagine'])
  })
})
