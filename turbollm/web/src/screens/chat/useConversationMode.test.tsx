// useConversationMode against a fake recorder and a fake speaker. Each case below is one finding of the review of the first
// version of this hook: the machine is tested on its own in lib/voice/conversation-mode.test.ts, and these prove the wiring
// around it feeds it the right events (and never the wrong ones).
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useVoiceStore } from '../../stores/voice'
import type { ReplyVoice } from '../../lib/voice/reply-voice'
import { REPLY_START_MS, SPEAK_CLAIM_MS, useConversationMode } from './useConversationMode'
import type { VoicePhase } from './useVoiceInput'

// The speaker singleton, faked: a test decides what it is reading and when it goes silent.
const fakeSpeaker = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  const state = {
    /** What activeId() answers: each call takes the next value, the last one repeats. */
    queue: [null] as Array<string | null>,
    stop: vi.fn(),
    outcome: { id: 'reply-1', completed: true },
    lastOutcome: () => state.outcome,
    listeners,
    notify: () => { for (const l of [...listeners]) l() },
    activeId: () => (state.queue.length > 1 ? state.queue.shift()! : state.queue[0]),
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } },
  }
  return state
})
vi.mock('../../lib/voice/tts', () => ({ speaker: fakeSpeaker }))

interface Props { voicePhase: VoicePhase; replyStreaming: boolean; canListen: boolean; chatKey: string | null; enabled: boolean }

let visibility: DocumentVisibilityState = 'visible'

function setup(initial: Partial<Props> = {}, replyVoice?: () => ReplyVoice) {
  const start = vi.fn(async () => {})
  const cancel = vi.fn()
  const stopReply = vi.fn()
  const onStop = vi.fn()
  const props: Props = { voicePhase: 'idle', replyStreaming: false, canListen: true, chatKey: 'chat-1', enabled: true, ...initial }
  const hook = renderHook((p: Props) => useConversationMode({
    voice: { phase: p.voicePhase, start, cancel },
    replyStreaming: p.replyStreaming,
    canListen: p.canListen,
    chatKey: p.chatKey,
    stopReply,
    onStop,
    enabled: p.enabled,
    ...(replyVoice ? { replyVoice } : {}),
  }), { initialProps: props })
  const update = (change: Partial<Props>) => {
    Object.assign(props, change)
    act(() => hook.rerender({ ...props }))
  }
  /** The recorder moves through phases as it really does. */
  const voice = (...phases: VoicePhase[]) => { for (const phase of phases) update({ voicePhase: phase }) }
  return { ...hook, start, cancel, stopReply, onStop, update, voice }
}

beforeEach(() => {
  visibility = 'visible'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  fakeSpeaker.queue = [null]
  fakeSpeaker.outcome = { id: 'reply-1', completed: true }
  fakeSpeaker.stop.mockClear()
  fakeSpeaker.listeners.clear()
  useVoiceStore.setState({ audioMode: 'ask', readAloud: 'off', autoStop: false })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('a hands-free turn', () => {
  it('records, sends, waits for the reply, hears it read out, and listens again', () => {
    vi.useFakeTimers()
    const h = setup()
    act(() => h.result.current.enable())
    expect(h.result.current.active).toBe(true)
    expect(h.start).toHaveBeenCalledTimes(1)
    h.voice('starting', 'recording')
    h.voice('transcribing')
    expect(h.result.current.phase).toBe('transcribing')
    act(() => h.result.current.emit({ type: 'message-sent' }))
    h.voice('idle')
    expect(h.result.current.phase).toBe('generating')
    h.update({ replyStreaming: true })
    fakeSpeaker.queue = ['reply-1']
    h.update({ replyStreaming: false })
    expect(h.result.current.phase).toBe('speaking')
    expect(h.start).toHaveBeenCalledTimes(1) // the mic stays shut while the reply is read out
    fakeSpeaker.queue = [null]
    act(() => fakeSpeaker.notify())
    expect(h.result.current.phase).toBe('recording')
    expect(h.start).toHaveBeenCalledTimes(2)
  })
})

describe('review finding 1: a failed turn ends the turn, not the mode', () => {
  it('a recording that held no speech (auto-stop dropped it) leaves the mode on and idle', () => {
    const h = setup()
    act(() => h.result.current.enable())
    h.voice('starting', 'recording', 'idle')
    expect(h.result.current.active).toBe(true)
    expect(h.result.current.phase).toBe('idle')
  })

  it('the next tap on the mic then starts a fresh turn', () => {
    const h = setup()
    act(() => h.result.current.enable())
    h.voice('starting', 'recording', 'idle')
    act(() => h.result.current.interrupt())
    expect(h.result.current.phase).toBe('recording')
    expect(h.start).toHaveBeenCalledTimes(2)
  })
})

describe('review finding 2: the audio route', () => {
  it('a clip attached as audio hands the message over from recording, and the recorder letting go does not end the loop', () => {
    const h = setup()
    act(() => h.result.current.enable())
    h.voice('starting', 'recording')
    act(() => h.result.current.emit({ type: 'message-sent' })) // attach() calls onClip first ...
    h.voice('idle') // ... and only then lets the recorder go
    expect(h.result.current.active).toBe(true)
    expect(h.result.current.phase).toBe('generating')
  })
})

describe('review finding 3: a transcription that gives nothing', () => {
  it('whisper returning no text (or failing) does not leave the loop stuck in transcribing', () => {
    const h = setup()
    act(() => h.result.current.enable())
    h.voice('starting', 'recording', 'transcribing')
    expect(h.result.current.phase).toBe('transcribing')
    h.voice('idle') // no onText: nothing was recognised
    expect(h.result.current.phase).toBe('idle')
    expect(h.result.current.active).toBe(true)
  })

  it('a tap while it is transcribing drops that clip and records again', () => {
    const h = setup()
    act(() => h.result.current.enable())
    h.voice('starting', 'recording', 'transcribing')
    act(() => h.result.current.interrupt())
    expect(h.cancel).toHaveBeenCalled()
    h.voice('idle') // the cancelled transcription lets go: that is not an empty clip
    expect(h.result.current.phase).toBe('recording')
    expect(h.start).toHaveBeenCalledTimes(2)
  })
})

describe('review finding 4: barge-in while the reply is being written', () => {
  it('stops that reply and listens, with the mode still on', () => {
    const h = setup()
    act(() => h.result.current.enable())
    h.voice('starting', 'recording', 'transcribing')
    act(() => h.result.current.emit({ type: 'message-sent' }))
    h.voice('idle')
    h.update({ replyStreaming: true })
    act(() => h.result.current.interrupt())
    expect(h.stopReply).toHaveBeenCalledTimes(1)
    expect(h.result.current.active).toBe(true)
    expect(h.result.current.phase).toBe('recording')
    expect(h.start).toHaveBeenCalledTimes(2) // the stopped reply was still streaming, and that did not fail the turn
  })
})

describe('review finding 5: a microphone that would not open', () => {
  it('denied permission (starting, then idle) fails the turn instead of leaving a dead recording state', () => {
    const h = setup()
    act(() => h.result.current.enable())
    h.voice('starting', 'idle')
    expect(h.result.current.phase).toBe('idle')
    expect(h.result.current.active).toBe(true)
  })

  it('no model ready: the mic is not opened for the turn', () => {
    const h = setup({ canListen: true })
    act(() => h.result.current.enable())
    h.voice('starting', 'recording', 'idle')
    h.update({ canListen: false })
    act(() => h.result.current.interrupt())
    expect(h.result.current.phase).toBe('idle')
    expect(h.start).toHaveBeenCalledTimes(1)
  })

  it('cannot be turned on without a model ready', () => {
    const h = setup({ canListen: false })
    act(() => h.result.current.enable())
    expect(h.result.current.active).toBe(false)
    expect(h.start).not.toHaveBeenCalled()
  })
})

describe('review finding 6: privacy', () => {
  it('never opens the mic while the tab is hidden', () => {
    visibility = 'hidden'
    const h = setup()
    act(() => h.result.current.enable())
    expect(h.start).not.toHaveBeenCalled()
    expect(h.result.current.phase).toBe('idle')
  })

  it('hiding the tab mid-clip ends the mode and drops the clip, instead of sending it and looping on', () => {
    const h = setup()
    act(() => h.result.current.enable())
    h.voice('starting', 'recording')
    visibility = 'hidden'
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(h.result.current.active).toBe(false)
    expect(h.cancel).toHaveBeenCalled()
  })

  it('does not reopen the mic after a reply once the tab is hidden', () => {
    vi.useFakeTimers()
    const h = setup()
    act(() => h.result.current.enable())
    h.voice('starting', 'recording', 'transcribing')
    act(() => h.result.current.emit({ type: 'message-sent' }))
    h.voice('idle')
    h.update({ replyStreaming: true })
    fakeSpeaker.queue = ['reply-1']
    h.update({ replyStreaming: false })
    expect(h.result.current.phase).toBe('speaking')
    visibility = 'hidden'
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(h.result.current.active).toBe(false)
    expect(h.start).toHaveBeenCalledTimes(1)
  })
})

describe('review finding 7: a message the chat refused', () => {
  it('stops waiting for a reply that never starts', () => {
    vi.useFakeTimers()
    const h = setup()
    act(() => h.result.current.enable())
    h.voice('starting', 'recording', 'transcribing')
    act(() => h.result.current.emit({ type: 'message-sent' }))
    h.voice('idle')
    expect(h.result.current.phase).toBe('generating')
    act(() => { vi.advanceTimersByTime(REPLY_START_MS + 10) })
    expect(h.result.current.phase).toBe('idle')
    expect(h.result.current.active).toBe(true)
  })

  it('does not give up on a reply that did start', () => {
    vi.useFakeTimers()
    const h = setup()
    act(() => h.result.current.enable())
    h.voice('starting', 'recording', 'transcribing')
    act(() => h.result.current.emit({ type: 'message-sent' }))
    h.voice('idle')
    h.update({ replyStreaming: true })
    act(() => { vi.advanceTimersByTime(REPLY_START_MS * 3) })
    expect(h.result.current.phase).toBe('generating')
  })

  it('a send that comes back refused ends the turn at once', () => {
    const h = setup()
    act(() => h.result.current.enable())
    h.voice('starting', 'recording', 'transcribing')
    act(() => h.result.current.emit({ type: 'message-sent' }))
    act(() => h.result.current.emit({ type: 'send-failed' }))
    expect(h.result.current.phase).toBe('idle')
    expect(h.result.current.active).toBe(true)
  })

  it('a reply that ends without being read aloud leaves the turn at idle after the grace', () => {
    vi.useFakeTimers()
    const h = setup()
    act(() => h.result.current.enable())
    h.voice('starting', 'recording', 'transcribing')
    act(() => h.result.current.emit({ type: 'message-sent' }))
    h.voice('idle')
    h.update({ replyStreaming: true })
    h.update({ replyStreaming: false }) // the speaker never picked the reply up
    act(() => { vi.advanceTimersByTime(SPEAK_CLAIM_MS + 200) })
    expect(h.result.current.phase).toBe('idle')
    expect(h.result.current.active).toBe(true)
  })
})

describe('review finding 8: the user’s voice settings are not rewritten', () => {
  it('turning the mode on leaves audioMode, readAloud and autoStop as they were, and says it is hands-free', () => {
    const h = setup()
    act(() => h.result.current.enable())
    expect(useVoiceStore.getState().audioMode).toBe('ask')
    expect(useVoiceStore.getState().readAloud).toBe('off')
    expect(useVoiceStore.getState().autoStop).toBe(false)
    expect(h.result.current.handsFree()).toBe(true)
    act(() => h.result.current.disable())
    expect(h.result.current.handsFree()).toBe(false)
  })
})

describe('the low findings', () => {
  it('moving to another chat ends the mode, but the chat this loop’s first message creates does not', () => {
    const h = setup({ chatKey: null })
    act(() => h.result.current.enable())
    h.update({ chatKey: 'created-by-the-first-message' })
    expect(h.result.current.active).toBe(true)
    h.update({ chatKey: 'another-chat' })
    expect(h.result.current.active).toBe(false)
  })

  it('a chat that is left for a new one (null) ends the mode too', () => {
    const h = setup({ chatKey: 'chat-1' })
    act(() => h.result.current.enable())
    h.update({ chatKey: null })
    expect(h.result.current.active).toBe(false)
  })

  it('a reply the speaker finished before the hook subscribed still lets the loop go on', () => {
    vi.useFakeTimers()
    const h = setup()
    act(() => h.result.current.enable())
    h.voice('starting', 'recording', 'transcribing')
    act(() => h.result.current.emit({ type: 'message-sent' }))
    h.voice('idle')
    h.update({ replyStreaming: true })
    fakeSpeaker.queue = ['reply-1', null] // reading when the stream ends, silent by the time speaking is subscribed to
    h.update({ replyStreaming: false })
    expect(h.result.current.phase).toBe('recording')
    expect(h.start).toHaveBeenCalledTimes(2)
  })

  it('leaving the screen with the mode on stops whatever the speaker is reading', () => {
    const h = setup()
    act(() => h.result.current.enable())
    fakeSpeaker.stop.mockClear()
    h.unmount()
    expect(fakeSpeaker.stop).toHaveBeenCalled()
  })

  it('turning the mode off cancels the clip being recorded', () => {
    const h = setup()
    act(() => h.result.current.enable())
    h.voice('starting', 'recording')
    act(() => h.result.current.disable())
    expect(h.cancel).toHaveBeenCalled()
    expect(h.result.current.active).toBe(false)
    h.voice('idle') // the cancelled recording lets go: nothing wakes the machine
    expect(h.result.current.phase).toBe('idle')
  })
})

// #329's review: nothing checked that the opt-in actually gates the loop. Deleting the gate failed no test.
describe('the Settings opt-in is the master switch', () => {
  it('cannot be turned on while the opt-in is off', () => {
    const h = setup({ enabled: false })
    act(() => h.result.current.enable())
    expect(h.result.current.active).toBe(false)
    expect(h.start).not.toHaveBeenCalled()
  })

  it('turning the opt-in off while the mode is on ends it and drops the clip in progress', () => {
    const h = setup()
    act(() => h.result.current.enable())
    h.voice('starting', 'recording')
    h.update({ enabled: false })
    expect(h.result.current.active).toBe(false)
    expect(h.cancel).toHaveBeenCalled()
  })

  it('turning it off mid-reply stops the speech', () => {
    vi.useFakeTimers()
    const h = setup()
    act(() => h.result.current.enable())
    h.voice('starting', 'recording', 'transcribing')
    act(() => h.result.current.emit({ type: 'message-sent' }))
    h.voice('idle')
    h.update({ replyStreaming: true })
    fakeSpeaker.queue = ['reply-1']
    h.update({ replyStreaming: false })
    expect(h.result.current.phase).toBe('speaking')
    fakeSpeaker.stop.mockClear()
    h.update({ enabled: false })
    expect(h.result.current.active).toBe(false)
    expect(fakeSpeaker.stop).toHaveBeenCalled()
  })

  it('turning it off while the mode is off changes nothing, and it can be turned on again afterwards', () => {
    const h = setup({ enabled: false })
    h.update({ enabled: true })
    act(() => h.result.current.enable())
    expect(h.result.current.active).toBe(true)
  })
})


describe('reading completion safety', () => {
it('does not reopen the mic when reading was stopped or failed', () => {
  const h = setup()
  act(() => h.result.current.enable())
  h.voice('starting', 'recording', 'transcribing')
  act(() => h.result.current.emit({ type: 'message-sent' }))
  h.voice('idle')
  h.update({ replyStreaming: true })
  fakeSpeaker.queue = ['reply-1']
  h.update({ replyStreaming: false })
  expect(h.result.current.phase).toBe('speaking')
  fakeSpeaker.outcome = { id: 'reply-1', completed: false }
  fakeSpeaker.queue = [null]
  act(() => fakeSpeaker.notify())
  expect(h.result.current.phase).toBe('idle')
  expect(h.start).toHaveBeenCalledTimes(1)
})

it('does not reopen the mic after another reading replaces the claimed reply', () => {
  const h = setup()
  act(() => h.result.current.enable())
  h.voice('starting', 'recording', 'transcribing')
  act(() => h.result.current.emit({ type: 'message-sent' }))
  h.voice('idle')
  h.update({ replyStreaming: true })
  fakeSpeaker.queue = ['reply-1']
  h.update({ replyStreaming: false })
  fakeSpeaker.queue = ['manual-old-message']
  act(() => fakeSpeaker.notify())
  expect(h.result.current.phase).toBe('speaking')
  fakeSpeaker.outcome = { id: 'manual-old-message', completed: true }
  fakeSpeaker.queue = [null]
  act(() => fakeSpeaker.notify())
  expect(h.result.current.phase).toBe('idle')
  expect(h.result.current.active).toBe(true)
  expect(h.start).toHaveBeenCalledTimes(1)
})
})

describe('pending read-aloud when the mode stops', () => {
  it('drops queued speech when the beta is turned off during generation', () => {
    const h = setup()
    act(() => h.result.current.enable())
    h.voice('starting', 'recording', 'transcribing')
    act(() => h.result.current.emit({ type: 'message-sent' }))
    h.voice('idle')
    expect(h.result.current.phase).toBe('generating')
    h.update({ enabled: false })
    expect(h.onStop).toHaveBeenCalledOnce()
    expect(h.stopReply).not.toHaveBeenCalled()
    expect(h.result.current.active).toBe(false)
  })

  it('drops queued speech on an explicit stop too, but not while already off', () => {
    const h = setup()
    act(() => h.result.current.disable())
    expect(h.onStop).not.toHaveBeenCalled()
    act(() => h.result.current.enable())
    act(() => h.result.current.disable())
    expect(h.onStop).toHaveBeenCalledOnce()
  })
})


it('losing the model before stream metadata ends the turn without waiting for the watchdog', () => {
  const h = setup()
  act(() => h.result.current.enable())
  act(() => h.result.current.emit({ type: 'message-sent' }))
  expect(h.result.current.phase).toBe('generating')
  h.update({ canListen: false })
  expect(h.result.current.phase).toBe('idle')
  expect(h.result.current.active).toBe(true)
})

it('ignores a server-first stop refusal after barge-in starts a fresh recording', () => {
  const h = setup()
  act(() => h.result.current.enable())
  act(() => h.result.current.emit({ type: 'message-sent' }))
  act(() => h.result.current.interrupt())
  act(() => h.result.current.emit({ type: 'send-failed' }))
  expect(h.result.current.phase).toBe('recording')
  expect(h.result.current.active).toBe(true)
})

describe('the reply\'s voice is whatever replyVoice names (arch 3.4)', () => {
  /** A voice the test drives: what it is reading, how its last reading ended, and its stop. */
  function fakeVoice() {
    const listeners = new Set<() => void>()
    const voice = {
      reading: null as string | null,
      outcome: null as { id: string; completed: boolean } | null,
      stop: vi.fn(),
      activeId: () => voice.reading,
      lastOutcome: () => voice.outcome,
      subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } },
      finish: (completed: boolean) => {
        voice.outcome = { id: voice.reading!, completed }
        voice.reading = null
        for (const l of [...listeners]) l()
      },
    }
    return voice
  }

  /** Takes a turn to the reply being read by `voice`. */
  function toSpeaking(voice: ReturnType<typeof fakeVoice>) {
    const h = setup({}, () => voice)
    act(() => h.result.current.enable())
    h.voice('starting', 'recording')
    act(() => h.result.current.emit({ type: 'message-sent' }))
    h.voice('idle')
    h.update({ replyStreaming: true })
    voice.reading = 'reply-1'
    h.update({ replyStreaming: false })
    return h
  }

  it('hears the reply out through it and listens again, never asking the browser speaker', () => {
    const voice = fakeVoice()
    const h = toSpeaking(voice)
    expect(h.result.current.phase).toBe('speaking')
    act(() => voice.finish(true))
    expect(h.result.current.phase).toBe('recording')
    expect(h.start).toHaveBeenCalledTimes(2)
  })

  it('a reading it did not finish ends the turn without opening the mic', () => {
    const voice = fakeVoice()
    const h = toSpeaking(voice)
    act(() => voice.finish(false))
    expect(h.result.current.phase).toBe('idle')
    expect(h.start).toHaveBeenCalledTimes(1)
  })

  it('a reading it finished before the stream ended counts as heard: the mic reopens', () => {
    const voice = fakeVoice()
    const h = setup({}, () => voice)
    act(() => h.result.current.enable())
    h.voice('starting', 'recording')
    act(() => h.result.current.emit({ type: 'message-sent' }))
    h.voice('idle')
    h.update({ replyStreaming: true })
    voice.reading = 'reply-1'
    act(() => voice.finish(true))
    h.update({ replyStreaming: false })
    expect(h.result.current.phase).toBe('recording')
    expect(h.start).toHaveBeenCalledTimes(2)
  })

  it('a hands-free browser-voice turn: another message\'s read-aloud completing during generating does not reopen the mic', () => {
    vi.useFakeTimers()
    const h = setup({}, () => fakeSpeaker as unknown as ReplyVoice)
    act(() => h.result.current.enable())
    h.voice('starting', 'recording')
    act(() => h.result.current.emit({ type: 'message-sent' }))
    h.voice('idle')
    h.update({ replyStreaming: true })
    fakeSpeaker.outcome = { id: 'another-message', completed: true }
    h.update({ replyStreaming: false })
    act(() => { vi.advanceTimersByTime(SPEAK_CLAIM_MS + 200) })
    expect(h.result.current.phase).toBe('idle')
    expect(h.start).toHaveBeenCalledTimes(1)
  })

  it('a barge-in while it speaks stops it, not the browser speaker', () => {
    const voice = fakeVoice()
    const h = toSpeaking(voice)
    act(() => h.result.current.interrupt())
    expect(voice.stop).toHaveBeenCalled()
    expect(fakeSpeaker.stop).not.toHaveBeenCalled()
  })
})
