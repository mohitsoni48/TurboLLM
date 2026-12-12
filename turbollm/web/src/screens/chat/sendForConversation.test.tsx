import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { HandsFreeEvents } from '../../lib/voice/hands-free-session'
import { sendForConversation, type ConversationSendResult } from './sendForConversation'
import { useConversationMode, type ConversationSession } from './useConversationMode'

vi.mock('../../lib/voice/tts', () => ({
  speaker: { stop: vi.fn(), activeId: () => null, subscribe: () => () => {}, onProgress: () => () => {} },
  setTtsPauseReliable: vi.fn(),
}))

function deferred() {
  let resolve!: (result: ConversationSendResult) => void
  const promise = new Promise<ConversationSendResult>((done) => { resolve = done })
  return { promise, resolve }
}

/** The loop on a fake open microphone, already capturing the user's turn. */
function setup() {
  const start = vi.fn()
  const stopGeneration = vi.fn(async () => {})
  let events!: HandsFreeEvents
  const session: ConversationSession = {
    start: vi.fn(async () => {}), stop: vi.fn(), setGate: vi.fn(), commit: vi.fn(), discard: vi.fn(),
    resumeCapture: vi.fn(), ownTurn: vi.fn(), continueTurn: vi.fn(), forceTurnEnd: vi.fn(), reading: vi.fn(),
    health: () => ({ vad: 'silero', turn: 'smart-turn', bargeIn: true }),
  }
  const hook = renderHook(() => useConversationMode({
    voice: { phase: 'idle', start, cancel: vi.fn() },
    replyStreaming: false,
    canListen: true,
    chatKey: 'chat-1',
    stopGeneration,
    liveReplyId: () => null,
    liveContent: () => null,
    replyMarkdown: () => null,
    onToolCall: () => () => {},
    enabled: true,
    transcribe: vi.fn(async () => ''),
    clipRoute: () => 'text',
    sendText: vi.fn(),
    sendClip: vi.fn(),
    createSession: (e) => { events = e; return session },
  }))
  act(() => hook.result.current.enable())
  act(() => events.speechStart(0))
  return { ...hook, start, stopGeneration }
}

describe('hands-free send completion', () => {
  it('keeps the new recording after a prefill send is aborted by barge-in', async () => {
    const h = setup()
    const old = deferred()
    let pending!: Promise<void>
    act(() => { pending = sendForConversation(h.result.current, () => old.promise) })
    expect(h.result.current.phase).toBe('generating')
    act(() => h.result.current.interrupt())
    expect(h.stopGeneration).toHaveBeenCalledOnce()
    expect(h.result.current.phase).toBe('capturing')
    await act(async () => {
      old.resolve({ started: false, aborted: true })
      await pending
    })
    expect(h.result.current.phase).toBe('capturing')
    expect(h.result.current.active).toBe(true)
  })

  it('uses each result when overlapping sends settle in reverse order', async () => {
    const emit = vi.fn()
    const older = deferred()
    const newer = deferred()
    const first = sendForConversation({ emit }, () => older.promise)
    const second = sendForConversation({ emit }, () => newer.promise)
    newer.resolve({ started: true, aborted: false })
    await second
    older.resolve({ started: false, aborted: true })
    await first
    expect(emit.mock.calls.map(([event]) => event.type)).toEqual(['message-sent', 'message-sent'])
  })

  it('still ends the waiting turn when a send is genuinely refused', async () => {
    const h = setup()
    await act(async () => {
      await sendForConversation(h.result.current, async () => ({ started: false, aborted: false }))
    })
    expect(h.result.current.phase).toBe('idle')
    expect(h.result.current.active).toBe(true)
  })

  it('does not report failure after streaming started', async () => {
    const emit = vi.fn()
    await sendForConversation({ emit }, async () => ({ started: true, aborted: false }))
    expect(emit).toHaveBeenCalledExactlyOnceWith({ type: 'message-sent' })
  })
  it('ignores an old refusal after a newer send is already generating', async () => {
    const h = setup()
    const old = deferred()
    const fresh = deferred()
    let first!: Promise<void>
    let second!: Promise<void>
    act(() => { first = sendForConversation(h.result.current, () => old.promise) })
    act(() => h.result.current.interrupt())
    act(() => { second = sendForConversation(h.result.current, () => fresh.promise) })
    expect(h.result.current.phase).toBe('generating')
    await act(async () => { old.resolve({ started: false, aborted: false }); await first })
    expect(h.result.current.phase).toBe('generating')
    await act(async () => { fresh.resolve({ started: false, aborted: false }); await second })
    expect(h.result.current.phase).toBe('idle')
  })

})
