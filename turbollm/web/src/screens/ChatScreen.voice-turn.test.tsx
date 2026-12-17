// Which turns are voice turns (ADR-501, founder ruling OR-14): only the transcribed text of the hands-free loop is sent
// with `voice: true`, so the daemon holds title and memory work during the run (ADR-502). A typed message or an attachment sent with
// Send, a clip sent as audio, and a pure-voice turn never are. The hands-free loop also transcribes for a conversation.
// Regenerate of a voice reply during a cascade run is a voice turn too; Save & Resend is typed, so never (OR-1, OR-14).
// The conversation hook is a stand-in: what is tested is what the screen hands it and what the screen sends.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelEntry } from '../lib/types'
import type { VoiceClip } from '../lib/voice/recorder'
import { transcribeClip } from '../lib/voice/voice-api'
import { VOICE_VIEW_OFF, voiceView } from '../lib/voice/voice-view'
import { useVoiceStore } from '../stores/voice'
import { quietOrb } from './chat/voice/voice-test-support'
import type { useConversationMode } from './chat/useConversationMode'

vi.setConfig({ testTimeout: 30_000 })

type ConversationOptions = Parameters<typeof useConversationMode>[0]

let conversationActive = false
let conversationOptions: ConversationOptions | null = null
vi.mock('./chat/useConversationMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./chat/useConversationMode')>()
  return {
    ...actual,
    useConversationMode: (options: ConversationOptions) => {
      conversationOptions = options
      return {
        active: conversationActive,
        phase: conversationActive ? 'listening' : 'idle',
        enable: vi.fn(),
        disable: vi.fn(),
        interrupt: vi.fn(),
        emit: vi.fn(),
        handsFree: () => conversationActive,
        sendWhenSettled: (send: () => void) => send(),
        level: () => null,
      }
    },
  }
})
vi.mock('./chat/VoiceBar', () => ({ VoiceBar: () => <div data-testid="voice-bar" /> }))

vi.mock('../lib/voice/voice-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/voice/voice-api')>()),
  transcribeClip: vi.fn(async () => ({ text: 'heard' })),
  warmVoice: vi.fn(),
}))
vi.mock('../lib/voice/voice-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/voice/voice-queries')>()),
  useVoiceStatus: () => ({ data: { stt: { available: true } } }),
}))

/** The loaded model: hears audio, answers aloud. */
let modelAudio = false
let modelAudioOut = false
const sent: unknown[][] = []
const continued: unknown[][] = []

vi.mock('../lib/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/queries')>()
  const { useQuery } = await import('@tanstack/react-query')
  return {
    ...actual,
    useStatus: () => ({
      data: { engine: { state: 'running' }, model: { key: 'qwen3-8b', name: 'Qwen3 8B', ctx: 8192, audio: modelAudio, audioOut: modelAudioOut } },
      isError: false,
      error: null,
    }),
    useModels: () => useQuery({ queryKey: actual.queryKeys.models, queryFn: async () => ({ models: [LOADED_ROW] }) }),
    useModelActions: () => ({ load: { mutate: vi.fn(), isPending: false }, eject: { mutate: vi.fn(), isPending: false } }),
    useModelDetail: () => ({ data: undefined }),
    useEngines: () => ({ data: undefined }),
    useSettings: () => ({ query: { data: undefined } }),
    useSysInfo: () => ({ data: { os: 'linux/x64' } }),
    useChatAgents: () => ({ data: [] }),
    useBuiltinAgentOverrides: () => ({ data: {} }),
  }
})

const LOADED_ROW: Partial<ModelEntry> = {
  key: 'qwen3-8b', name: 'Qwen3 8B', quant: 'Q8_0', incomplete: false, parseError: null, loaded: true, compatibleWithActiveEngine: true,
}

const BASE_CONV = {
  id: 'c1', title: 'A chat', systemPrompt: '', modelKey: 'qwen3-8b', sampling: {}, expertMode: false,
  skillIds: [], allowedTools: ['web_search'], preserveThinking: true,
  messages: [
    { id: 'm1', role: 'user', content: 'hello', toolCalls: [], createdAt: '2026-11-15T00:00:00Z' },
    { id: 'm2', role: 'assistant', content: 'hi there', toolCalls: [], createdAt: '2026-11-15T00:00:01Z', stats: { ctxUsed: 10, ctxMax: 8192 } as ReplyStats },
  ],
}
type ReplyStats = { ctxUsed: number; ctxMax: number; voice?: boolean }
let conv: typeof BASE_CONV = BASE_CONV

/** The chat's last reply was answered as a voice turn (the daemon's `stats.voice`). */
function lastReplyWasVoice() {
  const [question, reply] = BASE_CONV.messages
  conv = { ...BASE_CONV, messages: [question, { ...reply, stats: { ctxUsed: 10, ctxMax: 8192, voice: true } }] }
}

vi.mock('../lib/chat-queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/chat-queries')>()
  return {
    ...actual,
    useConversation: () => ({ data: conv }),
    useConversationMutations: () => {
      const idle = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false })
      return {
        create: idle(), update: idle(), compact: idle(), deleteMsg: idle(), editMsg: idle(), regenerate: idle(), stop: idle(), undoCompaction: idle(),
      }
    },
  }
})

vi.mock('../lib/chat-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/chat-api')>()
  return {
    ...actual,
    // eslint-disable-next-line require-yield
    sendMessage: async function* (...args: unknown[]) { sent.push(args) },
    // eslint-disable-next-line require-yield
    continueConversation: async function* (...args: unknown[]) { continued.push(args) },
  }
})

vi.mock('../lib/link-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/link-queries')>()),
  useLinks: () => ({ data: [] }),
  useRemoteModels: () => ({ data: [] }),
  useLinkStatus: () => ({ data: undefined }),
}))
vi.mock('../lib/agent-api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/agent-api')>()), fetchSkills: () => Promise.resolve([]) }))
vi.mock('../lib/useIsDesktop', () => ({ useIsDesktop: () => true }))
vi.mock('../lib/pdf-extract', () => ({ extractPdfText: vi.fn() }))
vi.mock('./chat/ConversationSidebar', () => ({ ConversationSidebar: () => null }))
vi.mock('./chat/ConversationSettingsDialog', () => ({ ConversationSettingsDialog: () => null }))
vi.mock('./models/ModelDetailDialog', () => ({ ModelDetailDialog: () => null }))
vi.mock('../components/ModelLoadMenu', () => ({ ModelLoadMenu: () => null }))
vi.mock('../lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../lib/api')>()), track: vi.fn() }))

beforeEach(() => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
    clear: () => store.clear(),
  })
  quietOrb()
  sent.length = 0
  continued.length = 0
  conv = BASE_CONV
  conversationActive = false
  conversationOptions = null
  modelAudio = false
  modelAudioOut = false
  vi.mocked(transcribeClip).mockClear()
  act(() => useVoiceStore.setState({ conversation: true, overlayCollapsed: false }))
})

afterEach(() => {
  act(() => voiceView.patch(VOICE_VIEW_OFF))
  vi.unstubAllGlobals()
})

async function renderScreen() {
  const { ChatScreen } = await import('./ChatScreen')
  Object.defineProperty(Element.prototype, 'scrollTo', { configurable: true, writable: true, value: () => {} })
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/workspace/chat/c1']}>
        <Routes><Route path="/workspace/chat/:convId" element={<ChatScreen />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await waitFor(() => expect((screen.getByRole('textbox') as HTMLTextAreaElement).placeholder).toBe('Message Qwen3 8B'))
  return view
}

const composer = () => screen.getByRole('textbox') as HTMLTextAreaElement

async function typeAndSend(text: string) {
  fireEvent.change(composer(), { target: { value: text } })
  await act(async () => { fireEvent.keyDown(composer(), { key: 'Enter' }) })
}

async function attach(container: HTMLElement, file: File) {
  const input = container.querySelector('input[type="file"][accept*=".pdf"]') as HTMLInputElement
  fireEvent.change(input, { target: { files: [file] } })
  await screen.findByRole('button', { name: 'Remove attachment' })
}

/** The transcribed text of the hands-free loop, handed to the screen to send. */
async function speak(text: string) {
  await act(async () => { conversationOptions?.sendText(text) })
}

async function speakAsAudio() {
  const clip: VoiceClip = { blob: new Blob(['RIFF'], { type: 'audio/wav' }), durationMs: 1500 }
  await act(async () => { conversationOptions?.sendClip(clip) })
}

/** The one POST /messages the screen made: its content, and whether it was a voice turn and a spoken-reply turn. */
async function theSend(): Promise<{ content: unknown; images: unknown; docContext: unknown; voice: unknown; replyAudio: unknown; audio: unknown }> {
  await waitFor(() => expect(sent).toHaveLength(1))
  const args = sent[0]
  return { content: args[1], images: args[3], docContext: args[4], audio: args[10], replyAudio: args[11], voice: args[13] }
}

describe('ChatScreen: only a spoken turn is a voice turn', () => {
  it('sends the hands-free loop\'s transcribed text as a voice turn', async () => {
    conversationActive = true
    await renderScreen()

    await speak('what time is it')

    expect(await theSend()).toMatchObject({ content: 'what time is it', voice: true })
  })

  it('still sends a voice turn when the spoken text picks up what was left in the chat box', async () => {
    conversationActive = true
    await renderScreen()
    fireEvent.change(composer(), { target: { value: 'about' } })

    await speak('the weather')

    expect(await theSend()).toMatchObject({ content: 'about the weather', voice: true })
  })

  it('never marks a message typed and sent with Send while hands-free is on', async () => {
    conversationActive = true
    await renderScreen()

    await typeAndSend('typed while talking')

    expect((await theSend()).voice).toBeUndefined()
  })

  it('never marks an image sent with Send while hands-free is on', async () => {
    conversationActive = true
    const { container } = await renderScreen()
    await attach(container, new File(['PNG'], 'photo.png', { type: 'image/png' }))

    await typeAndSend('look at this')

    const send = await theSend()
    expect(send.images).toHaveLength(1)
    expect(send.voice).toBeUndefined()
  })

  it('never marks a document sent with Send while hands-free is on', async () => {
    conversationActive = true
    const { container } = await renderScreen()
    await attach(container, new File(['some notes'], 'notes.txt', { type: 'text/plain' }))

    await typeAndSend('read this')

    const send = await theSend()
    expect(send.docContext).toContain('notes.txt')
    expect(send.voice).toBeUndefined()
  })

  it('never marks a typed message with the mode off', async () => {
    await renderScreen()

    await typeAndSend('just typing')

    expect((await theSend()).voice).toBeUndefined()
  })

  it('never marks a clip sent as audio to a model that hears it', async () => {
    conversationActive = true
    modelAudio = true
    await renderScreen()

    await speakAsAudio()

    const send = await theSend()
    expect(send.audio).toHaveLength(1)
    expect(send.voice).toBeUndefined()
  })

  it('never marks a pure-voice turn (a model that hears and answers aloud)', async () => {
    conversationActive = true
    modelAudio = true
    modelAudioOut = true
    await renderScreen()

    await speakAsAudio()

    const send = await theSend()
    expect(send.replyAudio).toBe(true)
    expect(send.voice).toBeUndefined()
  })
})

describe('ChatScreen: the hands-free loop transcribes for a conversation', () => {
  it('asks for the conversation\'s speech model when it transcribes a clip', async () => {
    conversationActive = true
    await renderScreen()
    const clip: VoiceClip = { blob: new Blob(['RIFF'], { type: 'audio/wav' }), durationMs: 1200 }
    const signal = new AbortController().signal

    const text = await conversationOptions?.transcribe?.(clip, signal)

    expect(text).toBe('heard')
    expect(transcribeClip).toHaveBeenCalledWith(clip.blob, { signal, purpose: 'conversation' })
  })
})

/** The one POST /continue the screen made: the reply it regenerates, the edit it resends, and whether it is a voice turn. */
async function theContinue(): Promise<{ regenerateId: unknown; edit: unknown; voice: unknown }> {
  await waitFor(() => expect(continued).toHaveLength(1))
  const args = continued[0]
  return { regenerateId: args[5], edit: args[6], voice: args[8] }
}

async function regenerateLastReply() {
  await act(async () => { fireEvent.click(await screen.findByTitle('Regenerate')) })
}

describe('ChatScreen: Regenerate and Save & Resend in a voice conversation', () => {
  it('regenerates a voice reply during a hands-free cascade run as a voice turn', async () => {
    lastReplyWasVoice()
    conversationActive = true
    await renderScreen()

    await regenerateLastReply()

    expect(await theContinue()).toMatchObject({ regenerateId: 'm2', voice: true })
  })

  it('regenerates a typed reply during the run as a typed turn', async () => {
    conversationActive = true
    await renderScreen()

    await regenerateLastReply()

    const regenerate = await theContinue()
    expect(regenerate.regenerateId).toBe('m2')
    expect(regenerate.voice).toBeFalsy()
  })

  it('regenerates a voice reply with the mode off as a typed turn', async () => {
    lastReplyWasVoice()
    await renderScreen()

    await regenerateLastReply()

    const regenerate = await theContinue()
    expect(regenerate.regenerateId).toBe('m2')
    expect(regenerate.voice).toBeFalsy()
  })

  it('regenerates a voice reply in a pure-voice run as a typed turn (its route is audio, not the cascade)', async () => {
    lastReplyWasVoice()
    conversationActive = true
    modelAudio = true
    modelAudioOut = true
    await renderScreen()

    await regenerateLastReply()

    const regenerate = await theContinue()
    expect(regenerate.regenerateId).toBe('m2')
    expect(regenerate.voice).toBeFalsy()
  })

  it('never sends Save & Resend as a voice turn, even of a voice reply\'s question during the run', async () => {
    lastReplyWasVoice()
    conversationActive = true
    await renderScreen()
    await act(async () => { fireEvent.keyDown(composer(), { key: 'ArrowUp' }) })
    fireEvent.change(screen.getByDisplayValue('hello'), { target: { value: 'hello again' } })

    await act(async () => { fireEvent.click(screen.getByText('Save & Resend')) })

    const resend = await theContinue()
    expect(resend.edit).toEqual({ messageId: 'm1', content: 'hello again' })
    expect(resend.voice).toBeFalsy()
  })
})
