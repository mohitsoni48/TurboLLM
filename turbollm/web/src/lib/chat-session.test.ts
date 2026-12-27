// The chat stream / reattach / stop orchestration, driven without React: a real
// QueryClient, a scripted frame generator in place of the SSE call.
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './api'
import { chatKeys } from './chat-queries'
import type { ChatFrame, Conversation } from './chat-types'

const toastError = vi.fn()
const toastInfo = vi.fn()
vi.mock('../components/ui/sonner', () => ({ toast: Object.assign((m: string) => toastInfo(m), { error: (m: string) => toastError(m) }) }))

const followCalls: { convId: string; first: unknown; opts?: { audio?: boolean } }[] = []
let script: (convId: string, signal: AbortSignal) => AsyncGenerator<ChatFrame>
vi.mock('./chat-api', () => ({
  followChatTurn: (convId: string, first: unknown, signal: AbortSignal, opts?: { audio?: boolean }) => {
    followCalls.push({ convId, first, opts })
    return script(convId, signal)
  },
  sendMessage: vi.fn(),
  continueConversation: vi.fn(),
}))

import { continueConversation, sendMessage } from './chat-api'
import { ChatSession } from './chat-session'

const META: ChatFrame = { event: 'meta', data: { userMessageId: 'u1', assistantMessageId: 'a1' } }

async function* frames(...list: (ChatFrame | Error)[]): AsyncGenerator<ChatFrame> {
  for (const f of list) {
    if (f instanceof Error) throw f
    yield f
  }
}

function makeSession(active: string | null = 'c1') {
  const qc = new QueryClient()
  const onActiveReplyDone = vi.fn()
  const session = new ChatSession({ qc, getActiveId: () => active, onActiveReplyDone })
  return { qc, session, onActiveReplyDone }
}

const conversation = (over: Partial<Conversation> = {}): Conversation => ({
  id: 'c1',
  messages: [{ id: 'a1', role: 'assistant', content: '', createdAt: 1 }],
  runningReplyId: 'a1',
  ...over,
} as Conversation)

beforeEach(() => {
  toastError.mockReset()
  toastInfo.mockReset()
  followCalls.length = 0
  vi.useRealTimers()
})

describe('ChatSession.follow', () => {
  it.each([
    { event: 'done', data: {} },
    { event: 'error', data: { code: 'engine_stopped', message: 'Engine stopped' } },
  ] satisfies ChatFrame[])('reads the persisted turn after $event even if the first GET is still pending', async (terminal) => {
    const { qc, session } = makeSession()
    const key = chatKeys.detail('c1')
    const stale = conversation()
    const final = { ...stale, runningReplyId: null, messages: stale.messages?.map((message) => ({ ...message, content: 'Saved text' })) }
    let finishFirst!: (value: Conversation) => void
    const firstRead = new Promise<Conversation>((resolve) => { finishFirst = resolve })
    const queryFn = vi.fn<() => Promise<Conversation>>()
      .mockReturnValueOnce(firstRead)
      .mockResolvedValue(final)
    const observer = new QueryObserver(qc, { queryKey: key, queryFn })
    const unsubscribe = observer.subscribe(() => {})
    try {
      expect(queryFn).toHaveBeenCalledTimes(1)
      expect(qc.getQueryData(key)).toBeUndefined()
      await session.follow('c1', new AbortController(), frames(META, terminal))
      finishFirst(stale)
      await vi.waitFor(() => expect(qc.getQueryData<Conversation>(key)?.messages?.[0]?.content).toBe('Saved text'))
      expect(qc.getQueryData<Conversation>(key)?.runningReplyId).toBeNull()
      expect(queryFn).toHaveBeenCalledTimes(2)
    } finally {
      unsubscribe()
    }
  })

  it('keeps the saved reply during the terminal refresh without invalidating another conversation', async () => {
    const { qc, session } = makeSession()
    const key = chatKeys.detail('c1')
    const otherKey = chatKeys.detail('c2')
    const stale = conversation()
    const saved = { ...stale.messages![0], content: 'Persisted assistant reply' }
    let resolveOld!: (value: Conversation) => void
    let resolveFinal!: (value: Conversation) => void
    const oldRead = new Promise<Conversation>((resolve) => { resolveOld = resolve })
    const finalRead = new Promise<Conversation>((resolve) => { resolveFinal = resolve })
    const queryFn = vi.fn<() => Promise<Conversation>>().mockReturnValueOnce(oldRead).mockReturnValueOnce(finalRead)
    qc.setQueryData(key, stale)
    qc.setQueryData(otherKey, conversation({ id: 'c2' }))
    const observer = new QueryObserver(qc, { queryKey: key, queryFn, staleTime: Infinity })
    const unsubscribe = observer.subscribe(() => {})
    try {
      await session.follow('c1', new AbortController(), frames(META, { event: 'done', data: { message: saved } }))
      expect(qc.getQueryData<Conversation>(key)?.messages?.[0]?.content).toBe(saved.content)
      expect(qc.getQueryState(otherKey)?.isInvalidated).toBe(false)
      expect(queryFn).toHaveBeenCalledTimes(2)
      resolveOld(stale)
      await oldRead
      expect(qc.getQueryData<Conversation>(key)?.messages?.[0]?.content).toBe(saved.content)
      expect(qc.getQueryData<Conversation>(key)?.runningReplyId).toBeNull()
      resolveFinal(conversation({ runningReplyId: null, messages: [saved] }))
      await vi.waitFor(() => expect(qc.getQueryState(key)?.fetchStatus).toBe('idle'))
      expect(qc.getQueryData<Conversation>(key)?.messages?.[0]?.content).toBe(saved.content)
    } finally {
      unsubscribe()
    }
  })

  it('opens a live entry at meta and grows it with reasoning and text deltas', async () => {
    const { session } = makeSession()
    const ac = new AbortController()
    const seen: string[] = []
    session.subscribe(() => seen.push(session.getSnapshot().liveByConv.c1?.content ?? '<none>'))
    // One frame per task, as a live reply arrives (one network read per token): each change is notified as it lands.
    async function* live(...list: ChatFrame[]): AsyncGenerator<ChatFrame> {
      for (const f of list) { await new Promise((r) => setTimeout(r, 0)); yield f }
    }
    const started = await session.follow('c1', ac, live(
      META,
      { event: 'reasoning', data: { delta: 'hm' } },
      { event: 'delta', data: { delta: 'Hel' } },
      { event: 'delta', data: { delta: 'lo' } },
    ))
    expect(started).toBe(true)
    expect(seen).toContain('Hel')
    expect(seen).toContain('Hello')
    // The stream ended without done: the live view goes, the conversation has the rest.
    expect(session.getSnapshot().liveByConv.c1).toBeUndefined()
  })

  it('rates the live reply by the tokens of the last 2 seconds', async () => {
    let clock = 10_000
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock)
    try {
      const { session } = makeSession()
      let rate: number | undefined
      await session.follow('c1', new AbortController(), (async function* () {
        yield META
        for (let i = 0; i < 10; i++) yield { event: 'reasoning', data: { delta: 'x' } } as ChatFrame
        clock = 12_500 // the first 10 have left the window
        for (let i = 0; i < 4; i++) yield { event: 'delta', data: { delta: 'y' } } as ChatFrame
        rate = session.getSnapshot().liveByConv.c1?.liveGenTps
      })())
      expect(rate).toBe(2) // 4 tokens over 2 seconds
    } finally {
      now.mockRestore()
    }
  })

  // An attach replays every frame the daemon kept (up to 6,000) in one burst, all within the rate's 2-second window:
  // every one is counted and none is dropped. (Copying the window per token made that replay quadratic; the window
  // now grows in place.)
  it('counts every frame of a long replayed reply into the rate', async () => {
    const now = vi.spyOn(performance, 'now').mockImplementation(() => 50_000)
    try {
      const { session } = makeSession()
      let live: { genTokens: number; liveGenTps: number } | undefined
      await session.follow('c1', new AbortController(), (async function* () {
        yield META
        for (let i = 0; i < 6000; i++) yield { event: 'reasoning', data: { delta: 'x' } } as ChatFrame
        live = session.getSnapshot().liveByConv.c1
      })())
      expect(live?.genTokens).toBe(6000)
      expect(live?.liveGenTps).toBe(3000) // 6,000 tokens in one 2-second window
    } finally {
      now.mockRestore()
    }
  })

  // A refreshed page attaching to a reply that waits for approval: the daemon replays every frame so far in one burst.
  // Notifying React per frame made it throw "Maximum update depth exceeded", and the approval bar never showed.
  it('notifies a replayed burst of frames once at its start and once at its end, with the final state', async () => {
    const { session } = makeSession()
    let calls = 0
    const states: string[] = []
    session.subscribe(() => { calls++; const l = session.getSnapshot().liveByConv.c1; states.push(l ? `${l.reasoning.length}:${l.timeline.map((b) => b.kind).join(',')}` : '<none>') })
    const burst: ChatFrame[] = [META, ...Array.from({ length: 400 }, () => ({ event: 'reasoning', data: { delta: 'x' } }) as ChatFrame),
      { event: 'tool_call', data: { id: 't1', name: 'run_code', args: { code: '2 + 2' }, status: 'awaiting_approval' } }]
    const ac = new AbortController()
    const following = session.follow('c1', ac, (async function* () { yield* burst; await new Promise((r) => ac.signal.addEventListener('abort', r)) })())
    await new Promise((r) => setTimeout(r, 5))
    expect(calls).toBeLessThanOrEqual(3)
    expect(states.at(-1)).toBe('400:tool')
    expect(session.getSnapshot().liveByConv.c1?.timeline.find((b) => b.kind === 'tool')).toMatchObject({ call: { status: 'awaiting_approval' } })
    ac.abort()
    await following
  })

  it('keeps the text so far across a repeated meta, and clears it on reset', async () => {
    const { session } = makeSession()
    let mid: unknown
    let afterReset: unknown
    const gen = (async function* () {
      yield META
      yield { event: 'delta', data: { delta: 'abc' } } as ChatFrame
      yield META
      mid = session.getSnapshot().liveByConv.c1?.content
      yield { event: 'reset', data: {} } as ChatFrame
      afterReset = session.getSnapshot().liveByConv.c1?.content
    })()
    await session.follow('c1', new AbortController(), gen)
    expect(mid).toBe('abc')
    expect(afterReset).toBe('')
  })

  it('on done patches the saved reply into the cache, drops live, and nudges the scroller for the open chat', async () => {
    vi.useFakeTimers()
    const { qc, session, onActiveReplyDone } = makeSession('c1')
    qc.setQueryData(chatKeys.detail('c1'), conversation())
    await session.follow('c1', new AbortController(), frames(
      META,
      { event: 'delta', data: { delta: 'Hi' } },
      { event: 'done', data: {} },
    ))
    const cached = qc.getQueryData<Conversation>(chatKeys.detail('c1'))
    expect(cached?.runningReplyId).toBeNull()
    expect(cached?.messages?.[0].content).toBe('Hi')
    expect(session.getSnapshot().liveByConv.c1).toBeUndefined()
    expect(session.getSnapshot().recentlyCompletedIds.has('c1')).toBe(false)
    vi.advanceTimersByTime(80)
    expect(onActiveReplyDone).toHaveBeenCalledTimes(1)
  })

  it('takes a spoken reply\'s audio_end frame in its stride: the text and the saved reply are as without it', async () => {
    const { qc, session } = makeSession('c1')
    qc.setQueryData(chatKeys.detail('c1'), conversation())
    const audioEnd: ChatFrame = { event: 'audio_end', data: { replyId: 'a1', chunks: 3, samples: 1680, sampleRate: 24000 }, seq: 1 }
    await session.follow('c1', new AbortController(), frames(META, audioEnd, { event: 'delta', data: { delta: 'Hi' } }, { event: 'done', data: {} }))
    expect(qc.getQueryData<Conversation>(chatKeys.detail('c1'))?.messages?.[0].content).toBe('Hi')
    expect(session.getSnapshot().liveByConv.c1).toBeUndefined()
  })

  it('marks a chat that finished in the background as recently completed, until acknowledged', async () => {
    const { session, onActiveReplyDone } = makeSession('other')
    await session.follow('c1', new AbortController(), frames(META, { event: 'done', data: {} }))
    expect(session.getSnapshot().recentlyCompletedIds.has('c1')).toBe(true)
    expect(onActiveReplyDone).not.toHaveBeenCalled()
    session.acknowledgeCompleted('c1')
    expect(session.getSnapshot().recentlyCompletedIds.has('c1')).toBe(false)
  })

  it('toasts a daemon notice once per chat', async () => {
    const { session } = makeSession()
    const notice: ChatFrame = { event: 'notice', data: { message: 'no tools' } }
    await session.follow('c1', new AbortController(), frames(META, notice, notice))
    await session.follow('c1', new AbortController(), frames(META, notice))
    expect(toastInfo).toHaveBeenCalledTimes(1)
    await session.follow('c2', new AbortController(), frames(META, notice))
    expect(toastInfo).toHaveBeenCalledTimes(2)
  })

  it('an error frame clears live, toasts, and the reply is not followed again', async () => {
    const { session } = makeSession()
    await session.follow('c1', new AbortController(), frames(META, { event: 'error', data: { code: 'x', message: 'boom' } }))
    expect(toastError).toHaveBeenCalledWith('boom')
    expect(session.getSnapshot().liveByConv.c1).toBeUndefined()
    expect(session.hasFinished('a1')).toBe(true)
  })

  it('a turn refused before meta reports false, hands the error to refused, and leaves another turn live', async () => {
    const { session } = makeSession()
    // Another turn of the chat is live.
    const first = new AbortController()
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    const running = session.follow('c1', first, (async function* () { yield META; await held })())
    await vi.waitFor(() => expect(session.getSnapshot().liveByConv.c1).toBeDefined())

    const refused = vi.fn()
    const err = new ApiError('generation_in_flight', 'busy', 409)
    const started = await session.follow('c1', new AbortController(), frames(err), { refused })
    expect(started).toBe(false)
    expect(refused).toHaveBeenCalledWith(err)
    expect(toastError).toHaveBeenCalledWith('busy')
    expect(session.getSnapshot().liveByConv.c1).toBeDefined()
    release()
    await running
  })

  it('a quiet attach that fails calls gaveUp instead of toasting', async () => {
    const { session } = makeSession()
    const gaveUp = vi.fn()
    await session.follow('c1', new AbortController(), frames(new Error('net')), { quiet: true, gaveUp })
    expect(gaveUp).toHaveBeenCalled()
    expect(toastError).not.toHaveBeenCalled()
  })

  it('claims the chat entry at meta and releases it when the turn ends', async () => {
    const { session } = makeSession()
    const ac = new AbortController()
    const p = session.follow('c1', ac, frames(META, { event: 'done', data: {} }))
    await p
    expect(session.isBusy('c1')).toBe(false)
  })
})

describe('ChatSession.stop', () => {
  it('puts the text so far into the cached reply, drops live, aborts the stream and reads again', async () => {
    const { qc, session } = makeSession()
    qc.setQueryData(chatKeys.detail('c1'), conversation())
    const invalidate = vi.spyOn(qc, 'invalidateQueries')
    const ac = new AbortController()
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    const running = session.follow('c1', ac, (async function* () {
      yield META
      yield { event: 'delta', data: { delta: 'partial' } } as ChatFrame
      await held
    })())
    await vi.waitFor(() => expect(session.getSnapshot().liveByConv.c1?.content).toBe('partial'))

    await session.stop('c1', 'a1', () => Promise.resolve({ stopped: false }))
    const cached = qc.getQueryData<Conversation>(chatKeys.detail('c1'))
    expect(cached?.runningReplyId).toBeNull()
    expect(cached?.messages?.[0].content).toBe('partial')
    expect(session.getSnapshot().liveByConv.c1).toBeUndefined()
    expect(ac.signal.aborted).toBe(true)
    expect(invalidate).toHaveBeenCalledWith({ queryKey: chatKeys.detail('c1') })
    release()
    await running
  })

  it('leaves the live view and its Stop in place when the daemon refuses', async () => {
    const { session } = makeSession()
    const ac = new AbortController()
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    const running = session.follow('c1', ac, (async function* () { yield META; await held })())
    await vi.waitFor(() => expect(session.getSnapshot().liveByConv.c1).toBeDefined())
    await session.stop('c1', 'a1', () => Promise.reject(new Error('x')))
    expect(toastError).toHaveBeenCalledWith('Could not stop the reply.')
    expect(session.getSnapshot().liveByConv.c1).toBeDefined()
    expect(ac.signal.aborted).toBe(false)
    release()
    await running
  })

  it('reads the chat a moment later when the daemon did stop it', async () => {
    vi.useFakeTimers()
    const { qc, session } = makeSession()
    const invalidate = vi.spyOn(qc, 'invalidateQueries')
    await session.stop('c1', 'a1', () => Promise.resolve({ stopped: true }))
    expect(invalidate).not.toHaveBeenCalled()
    vi.advanceTimersByTime(400)
    expect(invalidate).toHaveBeenCalledWith({ queryKey: chatKeys.detail('c1') })
  })
})

describe('ChatSession.abortAll / discard', () => {
  it('abortAll stops every followed stream and clears every live view', async () => {
    const { session } = makeSession()
    const a = new AbortController()
    const b = new AbortController()
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    const pa = session.follow('c1', a, (async function* () { yield META; await held })())
    const pb = session.follow('c2', b, (async function* () { yield META; await held })())
    await vi.waitFor(() => expect(Object.keys(session.getSnapshot().liveByConv)).toHaveLength(2))
    session.abortAll()
    expect(a.signal.aborted && b.signal.aborted).toBe(true)
    expect(session.getSnapshot().liveByConv).toEqual({})
    release()
    await Promise.all([pa, pb])
  })

  it('discard lets go of one chat only', async () => {
    const { session } = makeSession()
    const a = new AbortController()
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    const pa = session.follow('c1', a, (async function* () { yield META; await held })())
    await vi.waitFor(() => expect(session.getSnapshot().liveByConv.c1).toBeDefined())
    session.discard('c1')
    expect(a.signal.aborted).toBe(true)
    expect(session.getSnapshot().liveByConv.c1).toBeUndefined()
    release()
    await pa
  })
})

describe('ChatSession.attach', () => {
  it('follows the reply the daemon says runs, once', async () => {
    const { session } = makeSession()
    script = () => frames(META, { event: 'done', data: {} })
    session.attach('c1', 'a1', undefined, 1)
    await vi.waitFor(() => expect(session.hasFinished('a1')).toBe(true))
    expect(followCalls).toEqual([{ convId: 'c1', first: null }])
    // The reply ended here: a conversation read before the end still naming it is not followed again.
    session.attach('c1', 'a1', undefined, 2)
    expect(followCalls).toHaveLength(1)
  })

  it('does nothing without a running reply, or while the chat entry is held by the same reply', async () => {
    const { session } = makeSession()
    session.attach('c1', null, undefined, 1)
    session.attach(null, 'a1', undefined, 1)
    expect(followCalls).toHaveLength(0)

    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    script = () => (async function* () { yield META; await held })()
    session.attach('c1', 'a1', undefined, 1)
    await vi.waitFor(() => expect(session.getSnapshot().liveByConv.c1?.assistantId).toBe('a1'))
    session.attach('c1', 'a1', 'a1', 2)
    expect(followCalls).toHaveLength(1)
    // The daemon now names a newer reply than the one followed: that one is followed instead.
    script = () => frames(META)
    session.attach('c1', 'a2', 'a1', 3)
    expect(followCalls).toHaveLength(2)
    release()
  })

  it('after a give-up, tries again only once the conversation has been read again', async () => {
    const { session } = makeSession()
    script = () => frames(new Error('net'))
    session.attach('c1', 'a1', undefined, 1)
    await vi.waitFor(() => expect(followCalls).toHaveLength(1))
    await vi.waitFor(() => expect(session.isBusy('c1')).toBe(false))
    session.attach('c1', 'a1', undefined, 1)
    expect(followCalls).toHaveLength(1)
    session.attach('c1', 'a1', undefined, Date.now() + 1000)
    expect(followCalls).toHaveLength(2)
  })
})

describe('ChatSession lifecycle', () => {
  it('unmount lets go of followed streams but spares a send the daemon has not answered', async () => {
    const { session } = makeSession()
    const following = new AbortController()
    const posting = new AbortController()
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    const p1 = session.follow('c1', following, (async function* () { yield META; await held })())
    const p2 = session.follow('c2', posting, (async function* () { yield META; await held })())
    await vi.waitFor(() => expect(Object.keys(session.getSnapshot().liveByConv)).toHaveLength(2))
    session.accepting(posting, () => {}) // the POST is out, unanswered
    session.mount()
    session.unmount()
    expect(following.signal.aborted).toBe(true)
    expect(posting.signal.aborted).toBe(false)
    release()
    await Promise.all([p1, p2])
  })

  it('a send the daemon takes after the screen has gone is let go of at once', () => {
    const { session } = makeSession()
    const ac = new AbortController()
    const accepted = vi.fn()
    const onAccepted = session.accepting(ac, accepted)
    session.mount()
    session.unmount()
    onAccepted()
    expect(accepted).toHaveBeenCalled()
    expect(ac.signal.aborted).toBe(true)
  })
})

describe('ChatSession.send', () => {
  const settings = { thinkingBudget: -1, reasoningEffort: 'medium', remoteModel: undefined } as unknown as Parameters<ChatSession['send']>[2]

  /** The arguments the page's POST was made with, once followChatTurn runs the send it was handed. */
  async function sentArgs(message: Parameters<ChatSession['send']>[1]): Promise<unknown[]> {
    script = () => frames()
    vi.mocked(sendMessage).mockClear()
    await makeSession().session.send('c1', message, settings)
    const first = followCalls[0].first as (accepted: () => void) => unknown
    first(() => {})
    return vi.mocked(sendMessage).mock.calls[0]
  }

  it('forwards the message\'s audio clips to sendMessage, after the acceptance callback', async () => {
    const args = await sentArgs({ text: 'hi', images: ['data:image/png;base64,II'], audio: ['data:audio/wav;base64,AA'], docContext: '', textAttachmentNames: [] })
    expect(args[0]).toBe('c1')
    expect(args[1]).toBe('hi')
    expect(args[3]).toEqual(['data:image/png;base64,II'])
    expect(typeof args[9]).toBe('function')
    expect(args[10]).toEqual(['data:audio/wav;base64,AA'])
  })

  it('runs onAccepted once for a message the daemon takes after the screen has gone', async () => {
    script = () => frames()
    vi.mocked(sendMessage).mockClear()
    const { session } = makeSession()
    const onAccepted = vi.fn()
    session.mount()
    const sent = session.send('c1', { text: 'hi', images: [], docContext: '', textAttachmentNames: [] }, settings, onAccepted)
    const startPost = followCalls[0].first as (accepted: () => void) => unknown
    startPost(() => {})
    session.unmount()
    expect(onAccepted).not.toHaveBeenCalled()
    const daemonAnswered200 = vi.mocked(sendMessage).mock.calls[0][9] as () => void
    daemonAnswered200()
    expect(onAccepted).toHaveBeenCalledTimes(1)
    await sent
  })

  it('forwards a spoken-reply request after the clips', async () => {
    const asked = await sentArgs({ text: '', images: [], audio: ['data:audio/wav;base64,AA'], replyAudio: true, docContext: '', textAttachmentNames: [] })
    expect(asked[10]).toEqual(['data:audio/wav;base64,AA'])
    expect(asked[11]).toBe(true)
  })

  it('passes no spoken-reply request when the message does not ask', async () => {
    const plain = await sentArgs({ text: 'hi', images: [], docContext: '', textAttachmentNames: [] })
    expect(plain[11]).toBeUndefined()
  })

  it('passes no audio when the message has none', async () => {
    const args = await sentArgs({ text: 'hi', images: [], docContext: '', textAttachmentNames: [] })
    expect(args[10]).toBeUndefined()
  })

  it('asks for the spoken reply\'s live audio when the message does, and follows the turn with it', async () => {
    const args = await sentArgs({ text: '', images: [], audio: ['data:audio/wav;base64,AA'], replyAudio: true, streamAudio: true, docContext: '', textAttachmentNames: [] })
    expect(args[12]).toBe(true)
    expect(followCalls[0].opts?.audio).toBe(true)
  })

  it('without streamAudio the send and its follow ask for no live audio', async () => {
    const args = await sentArgs({ text: '', images: [], audio: ['data:audio/wav;base64,AA'], replyAudio: true, docContext: '', textAttachmentNames: [] })
    expect(args[12]).toBeUndefined()
    expect(followCalls[0].opts?.audio).toBeFalsy()
  })

  it('passes a voice turn through to sendMessage, after the live-audio request', async () => {
    const args = await sentArgs({ text: 'what time is it', images: [], voice: true, docContext: '', textAttachmentNames: [] })
    expect(args[13]).toBe(true)
  })

  it('passes no voice flag when the message is not a voice turn', async () => {
    const args = await sentArgs({ text: 'hi', images: [], docContext: '', textAttachmentNames: [] })
    expect(args[13]).toBeUndefined()
  })
})

describe('ChatSession.regenerate', () => {
  const settings = { thinkingBudget: -1, reasoningEffort: 'medium', remoteModel: undefined } as unknown as Parameters<ChatSession['regenerate']>[2]

  /** The arguments the page's /continue was made with, once followChatTurn runs the call it was handed. */
  async function continuedArgs(...voice: [] | [boolean]): Promise<unknown[]> {
    script = () => frames()
    vi.mocked(continueConversation).mockClear()
    await makeSession().session.regenerate('c1', 'a1', settings, ...voice)
    const first = followCalls[0].first as (accepted: () => void) => unknown
    first(() => {})
    return vi.mocked(continueConversation).mock.calls[0]
  }

  it('passes a voice regenerate through to continueConversation, after the acceptance callback', async () => {
    const args = await continuedArgs(true)
    expect(args[5]).toBe('a1')
    expect(typeof args[7]).toBe('function')
    expect(args[8]).toBe(true)
  })

  it('passes no voice flag for a typed regenerate', async () => {
    const args = await continuedArgs()
    expect(args[8]).toBeUndefined()
  })
})

describe('ChatSession.onAudio', () => {
  const chunk = (index: number): ChatFrame => ({ event: 'audio_chunk', data: { replyId: 'a1', index, sampleRate: 24000, pcm16: 'AAAA' } })
  type Heard = { convId: string; replyId: string; event: string; index?: number }
  const listen = (session: ChatSession) => {
    const heard: Heard[] = []
    const off = session.onAudio((convId, replyId, frame) => {
      heard.push({ convId, replyId, event: frame.event, ...(frame.event === 'audio_chunk' ? { index: frame.data.index } : {}) })
    })
    return { heard, off }
  }

  it('hands chunks to its listeners only: 200 of them cause no notification and leave the live view as it was', async () => {
    const { session } = makeSession()
    let notified = 0
    session.subscribe(() => { notified++ })
    const { heard } = listen(session)
    const seen: Array<{ notified: number; live: unknown }> = []
    async function* turn(): AsyncGenerator<ChatFrame> {
      yield META
      await new Promise((r) => setTimeout(r, 0))
      seen.push({ notified, live: session.getSnapshot().liveByConv })
      for (let i = 0; i < 200; i++) yield chunk(i)
      seen.push({ notified, live: session.getSnapshot().liveByConv })
    }
    await session.follow('c1', new AbortController(), turn())
    expect(seen[1].notified).toBe(seen[0].notified)
    expect(seen[1].live).toBe(seen[0].live)
    expect(heard.filter((h) => h.event === 'audio_chunk').map((h) => h.index)).toEqual([...Array(200).keys()])
    expect(heard.every((h) => h.convId === 'c1' && h.replyId === 'a1')).toBe(true)
  })

  it('hands audio_end, then done once the live view is final, to its listeners', async () => {
    const { qc, session } = makeSession()
    qc.setQueryData(chatKeys.detail('c1'), conversation())
    const order: string[] = []
    session.onAudio((_c, _r, frame) => {
      if (frame.event === 'done') order.push(`done:${session.getSnapshot().liveByConv.c1 === undefined}:${qc.getQueryData<Conversation>(chatKeys.detail('c1'))?.messages?.[0].content}`)
      else order.push(frame.event)
    })
    await session.follow('c1', new AbortController(), frames(META, chunk(0), { event: 'audio_end', data: { replyId: 'a1', chunks: 1, samples: 1, sampleRate: 24000 }, seq: 1 }, { event: 'delta', data: { delta: 'Hi' } }, { event: 'done', data: {} }))
    expect(order).toEqual(['audio_chunk', 'audio_end', 'done:true:Hi'])
  })

  it('hands an error frame to its listeners too', async () => {
    const { session } = makeSession()
    const { heard } = listen(session)
    await session.follow('c1', new AbortController(), frames(META, chunk(0), { event: 'error', data: { code: 'engine_error', message: 'boom' } }))
    expect(heard.map((h) => h.event)).toEqual(['audio_chunk', 'error'])
  })

  it('an audio listener hears an error when a followed reply\'s stream ends without done', async () => {
    const { session } = makeSession()
    const { heard } = listen(session)
    await session.follow('c1', new AbortController(), frames(META, chunk(0)))
    expect(heard.map((h) => [h.event, h.replyId])).toEqual([['audio_chunk', 'a1'], ['error', 'a1']])
  })

  it('an audio listener hears an error when the follow throws', async () => {
    const { session } = makeSession()
    const { heard } = listen(session)
    await session.follow('c1', new AbortController(), frames(META, chunk(0), new TypeError('network error')))
    expect(heard.map((h) => h.event)).toEqual(['audio_chunk', 'error'])
  })

  it('no extra frame after done: a reply still playing out is not cut', async () => {
    const { session } = makeSession()
    const { heard } = listen(session)
    await session.follow('c1', new AbortController(), frames(META, chunk(0), { event: 'done', data: {} }))
    expect(heard.map((h) => h.event)).toEqual(['audio_chunk', 'done'])
  })

  it('a listener that unsubscribed gets nothing', async () => {
    const { session } = makeSession()
    const { heard, off } = listen(session)
    off()
    await session.follow('c1', new AbortController(), frames(META, chunk(0), { event: 'done', data: {} }))
    expect(heard).toEqual([])
  })
})

// Review P5 F-3: a voice-side listener that throws must never turn into a broken text reply.
describe('ChatSession listeners that throw', () => {
  it('an audio listener that throws leaves the reply streaming to its end', async () => {
    const { session, qc } = makeSession()
    qc.setQueryData(chatKeys.detail('c1'), conversation())
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    session.onAudio(() => { throw new Error('player broke') })
    await session.follow('c1', new AbortController(), frames(META,
      { event: 'audio_chunk', data: { replyId: 'a1', index: 0, sampleRate: 24000, pcm16: 'AAAA' } },
      { event: 'delta', data: { delta: 'Spoken.' } },
      { event: 'done', data: {} }))
    expect(qc.getQueryData<Conversation>(chatKeys.detail('c1'))?.messages?.[0].content).toBe('Spoken.')
    warn.mockRestore()
  })
})
