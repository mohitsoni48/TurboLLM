// A reply the model spoke: its clip is a player under its words, and the whole message when it has none. Never played by
// itself: autoplay belongs to a voice conversation, not to a message in the list.
import { render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MessageBubble } from './MessageBubble'
import type { Message } from '../../lib/chat-types'

const CLIP = `attachment:${'a'.repeat(64)}.wav`
const reply = (content: string, attachments: string[]): Message => ({
  id: 'a1', convId: 'c1', seq: 2, role: 'assistant', content, reasoning: '', attachments,
  textAttachments: [], toolCalls: [], stats: { aborted: false }, createdAt: '', variantGroup: null, isActive: true, edited: false,
})
const show = (m: Message, hideAudioPlayers?: boolean) => render(
  <QueryClientProvider client={new QueryClient()}>
    <MessageBubble message={m} isLast editingId={null} onEdit={() => {}} onEditSave={() => {}} onEditCancel={() => {}} onRegenerate={() => {}} onDelete={() => {}} hideAudioPlayers={hideAudioPlayers} />
  </QueryClientProvider>,
)

describe('MessageBubble — a spoken reply', () => {
  let play: ReturnType<typeof vi.fn>
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response(new Blob(['wav']), { status: 200 })))
    URL.createObjectURL = vi.fn(() => 'blob:reply-clip')
    URL.revokeObjectURL = vi.fn()
    play = vi.fn(() => Promise.resolve())
    HTMLMediaElement.prototype.play = play as unknown as typeof HTMLMediaElement.prototype.play
  })
  afterEach(() => vi.unstubAllGlobals())

  it('shows the words and a player for a reply with both', async () => {
    show(reply('The capital of France is Paris.', [CLIP]))
    expect(screen.getByText('The capital of France is Paris.')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByLabelText('Spoken reply').getAttribute('src')).toBe('blob:reply-clip'))
    expect(screen.queryByText('This message is empty.')).toBeNull()
  })

  it('shows only a player, not an empty-message card, for a reply with audio and no words', async () => {
    const { container } = show(reply('', [CLIP]))
    await waitFor(() => expect(screen.getByLabelText('Spoken reply')).toBeInTheDocument())
    expect(screen.queryByText('This message is empty.')).toBeNull()
    expect(screen.queryByText('Generation failed or was stopped.')).toBeNull()
    expect(container.querySelector('.prose-tllm')).toBeNull()
    // Nothing to copy, read aloud or edit; the message can still be regenerated and deleted.
    expect(screen.queryByTitle('Edit')).toBeNull()
    expect(screen.getByTitle('Regenerate')).toBeInTheDocument()
    expect(screen.getByTitle('Delete')).toBeInTheDocument()
  })

  it('shows no player for a reply that is only text', () => {
    show(reply('Just words.', []))
    expect(screen.getByText('Just words.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Spoken reply')).toBeNull()
    expect(screen.getByTitle('Edit')).toBeInTheDocument()
  })

  it('never starts playing by itself', async () => {
    show(reply('Hello.', [CLIP]))
    const player = await screen.findByLabelText('Spoken reply')
    expect(player).not.toHaveAttribute('autoplay')
    expect((player as HTMLAudioElement).autoplay).toBe(false)
    expect(play).not.toHaveBeenCalled()
  })

  it('says the reply is unavailable when its clip is gone, and keeps the words', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response('', { status: 404 })))
    show(reply('Still here.', [CLIP]))
    await waitFor(() => expect(screen.getByText('Spoken reply unavailable')).toBeInTheDocument())
    expect(screen.getByText('Still here.')).toBeInTheDocument()
  })

  it('leaves a user message\'s player as it was: labelled as a voice message', () => {
    show({ ...reply('', ['data:audio/wav;base64,AAAA']), role: 'user' })
    expect(screen.getByLabelText('Voice message')).toBeInTheDocument()
  })
})

describe('MessageBubble — what the user said in a voice message', () => {
  const VOICE_CLIP = 'data:audio/wav;base64,AAAA'
  const SAID = 'What is the capital of France?'
  const voiceMessage = (over: Partial<Message> = {}): Message => ({ ...reply('', [VOICE_CLIP]), id: 'u1', seq: 1, role: 'user', ...over })
  const columnOf = async () => (await screen.findByLabelText('Voice message')).closest('.flex-col') as HTMLElement

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response(new Blob(['wav']), { status: 200 })))
    URL.createObjectURL = vi.fn(() => 'blob:voice-clip')
    URL.revokeObjectURL = vi.fn()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('shows the written-down words under the player, in the muted style', async () => {
    show(voiceMessage({ transcript: SAID }))
    const column = await columnOf()
    const words = screen.getByText(SAID)
    expect(words).toHaveClass('text-muted')
    expect(column.lastElementChild).toBe(words)
    expect(screen.getByLabelText('Voice message').compareDocumentPosition(words) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('shows them under the typed note and the player when the message has both', async () => {
    show(voiceMessage({ content: 'Quick one:', transcript: SAID }))
    await columnOf()
    expect(screen.getByText('Quick one:')).toBeInTheDocument()
    expect(screen.getByText(SAID)).toHaveClass('text-muted')
  })

  it('adds nothing to the message while there are no words yet', async () => {
    show(voiceMessage())
    expect((await columnOf()).children).toHaveLength(1)
  })

  it('adds nothing for empty words', async () => {
    show(voiceMessage({ transcript: '' }))
    expect((await columnOf()).children).toHaveLength(1)
  })

  it('never shows a transcript on a reply', async () => {
    show({ ...reply('Paris.', [CLIP]), transcript: SAID })
    await screen.findByLabelText('Spoken reply')
    expect(screen.getByText('Paris.')).toBeInTheDocument()
    expect(screen.queryByText(SAID)).toBeNull()
  })
})

describe('MessageBubble — players hidden during a voice conversation (hideAudioPlayers)', () => {
  const VOICE_CLIP = 'data:audio/wav;base64,AAAA'
  const SAID = 'What is the capital of France?'
  const voiceMessage = (over: Partial<Message> = {}): Message => ({ ...reply('', [VOICE_CLIP]), id: 'u1', seq: 1, role: 'user', ...over })

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response(new Blob(['wav']), { status: 200 })))
    URL.createObjectURL = vi.fn(() => 'blob:clip')
    URL.revokeObjectURL = vi.fn()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('shows a voice message\'s player by default and when not hidden', () => {
    show(voiceMessage({ transcript: SAID }))
    expect(screen.getByLabelText('Voice message')).toBeInTheDocument()
    show({ ...voiceMessage({ transcript: SAID }), id: 'u2' }, false)
    expect(screen.getAllByLabelText('Voice message')).toHaveLength(2)
  })

  it('hides a voice message\'s player and keeps what the user said', () => {
    show(voiceMessage({ content: 'Quick one:', transcript: SAID }), true)
    expect(screen.queryByLabelText('Voice message')).toBeNull()
    expect(screen.getByText('Quick one:')).toBeInTheDocument()
    expect(screen.getByText(SAID)).toBeInTheDocument()
    expect(screen.queryByText('Voice message')).toBeNull()
  })

  it('shows a spoken reply\'s player when not hidden', () => {
    show(reply('The capital of France is Paris.', [VOICE_CLIP]), false)
    expect(screen.getByLabelText('Spoken reply')).toBeInTheDocument()
  })

  it('hides a spoken reply\'s player and keeps its words', () => {
    show(reply('The capital of France is Paris.', [VOICE_CLIP]), true)
    expect(screen.queryByLabelText('Spoken reply')).toBeNull()
    expect(screen.getByText('The capital of France is Paris.')).toBeInTheDocument()
    expect(screen.queryByText('This message is empty.')).toBeNull()
  })

  it('stands a muted "Voice message" line in for a hidden player on a voice message with no words at all', () => {
    show(voiceMessage(), true)
    expect(screen.queryByLabelText('Voice message')).toBeNull()
    expect(screen.getByText('Voice message')).toHaveClass('text-muted')
  })

  it('stands a muted "Spoken reply" line in for a hidden player on a reply with no words, not an empty-message card', () => {
    show(reply('', [VOICE_CLIP]), true)
    expect(screen.queryByLabelText('Spoken reply')).toBeNull()
    expect(screen.getByText('Spoken reply')).toHaveClass('text-muted')
    expect(screen.queryByText('This message is empty.')).toBeNull()
  })
})
