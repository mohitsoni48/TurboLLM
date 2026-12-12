import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConversationEvent, ConversationPhase, ConversationState } from './conversation-mode'
import { noticeOf, OverlayPublisher } from './overlay-publisher'
import { createVoiceView, VOICE_VIEW_OFF, voiceView } from './voice-view'

const on = (phase: ConversationPhase): ConversationState => ({ on: true, phase, cascade: true, resumeTo: null, bargeIn: false })
const OFF: ConversationState = { on: false, phase: 'idle', cascade: true, resumeTo: null, bargeIn: false }
const held = (phase: 'ducked' | 'confirming'): ConversationState => ({ ...on(phase), bargeIn: true, resumeTo: 'generating' })
const LOUDNESS = 'Speech detection fell back to loudness; interrupting by voice is off'
const HEADPHONES = 'Use headphones to interrupt by speaking'

function publisher() {
  const store = createVoiceView()
  return { store, overlay: new OverlayPublisher(store), view: () => store.get() }
}

afterEach(() => vi.useRealTimers())

describe('OverlayPublisher', () => {
  it('writes to the store it is given, not the page\'s', () => {
    const { overlay, view } = publisher()
    overlay.transition({ type: 'start' }, OFF, on('listening'), false)
    expect(view()).toMatchObject({ phase: 'listening', label: 'listening' })
    expect(voiceView.get()).toEqual(VOICE_VIEW_OFF)
  })

  it('shows the transcript, then clears both captions when a new turn is heard', () => {
    const { overlay, view } = publisher()
    overlay.transition({ type: 'transcribed', text: 'hello' }, on('transcribing'), on('transcribing'), false)
    expect(view().userCaption).toBe('hello')
    overlay.speech({ readingId: 'r', kind: 'reply', word: 'Hi', at: 0, piece: 'Hi there.', rate: 1, estimated: false }, on('speaking'), false)
    expect(view().assistantCaption).toEqual({ text: 'Hi there.', spokenTo: 2 })
    overlay.transition({ type: 'speech-start' }, on('listening'), on('capturing'), false)
    expect(view()).toMatchObject({ userCaption: '', assistantCaption: null, label: 'hearing' })
  })

  it('says why the loop paused, and clears it when it listens again', () => {
    const { overlay, view } = publisher()
    const failure: ConversationEvent = { type: 'failure', reason: 'stt' }
    overlay.transition(failure, on('listening'), on('idle'), false)
    expect(view()).toMatchObject({ label: 'paused', notice: 'Speech-to-text did not work.' })
    overlay.transition({ type: 'start' }, on('idle'), on('listening'), false)
    expect(view().notice).toBeNull()
  })

  it('says Speaking once the reply starts to be read, and Using a tool while a tool runs', () => {
    const { overlay, view } = publisher()
    overlay.transition({ type: 'message-sent' }, on('transcribing'), on('generating'), false)
    expect(view().label).toBe('thinking')
    overlay.speech({ readingId: 'r', kind: 'reply', state: 'start' }, on('generating'), false)
    expect(view().label).toBe('speaking')
    overlay.relabel(on('generating'), true)
    expect(view().label).toBe('tool')
  })

  it('keeps saying Speaking when a held reply resumes while still being written (not Thinking until its next word)', () => {
    const { overlay, view } = publisher()
    overlay.transition({ type: 'message-sent' }, on('transcribing'), on('generating'), false)
    overlay.speech({ readingId: 'r', kind: 'reply', state: 'start' }, on('generating'), false)
    overlay.transition({ type: 'speech-start' }, on('generating'), held('ducked'), false)
    expect(view().label).toBe('paused-listening')
    overlay.transition({ type: 'cut-in', verdict: 'echo', text: 'the' }, held('confirming'), on('generating'), false)
    expect(view().label).toBe('speaking')
  })

  it('says Thinking again for the reply of the next turn', () => {
    const { overlay, view } = publisher()
    overlay.transition({ type: 'message-sent' }, on('transcribing'), on('generating'), false)
    overlay.speech({ readingId: 'r', kind: 'reply', state: 'start' }, on('generating'), false)
    overlay.transition({ type: 'cut-in', verdict: 'words', text: 'wait' }, held('confirming'), on('transcribing'), false)
    overlay.transition({ type: 'message-sent' }, on('transcribing'), on('generating'), false)
    expect(view().label).toBe('thinking')
  })

  it('shows Interrupted for 500 ms, then what it was told', () => {
    vi.useFakeTimers()
    const { overlay, view } = publisher()
    overlay.transition({ type: 'interrupt' }, on('generating'), on('capturing'), false)
    overlay.interrupted(() => overlay.relabel(on('capturing'), false))
    expect(view().label).toBe('interrupted')
    vi.advanceTimersByTime(500)
    expect(view().label).toBe('hearing')
  })

  it('names the fallback detection once, and goes back to off when the mode ends', () => {
    const { overlay, view, store } = publisher()
    overlay.transition({ type: 'start' }, OFF, on('listening'), false)
    const listener = vi.fn()
    store.subscribe(listener)
    overlay.detectionFellBack(on('listening'), false, 'turn-model')
    overlay.detectionFellBack(on('listening'), false, 'turn-model')
    expect(view().notice).toBe('Using basic end-of-turn detection')
    expect(listener).toHaveBeenCalledTimes(1)
    overlay.transition({ type: 'stop' }, on('listening'), OFF, false)
    expect(view()).toEqual(VOICE_VIEW_OFF)
  })

  it('says once that speech detection fell back to loudness, which ends interrupting by voice', () => {
    const { overlay, view, store } = publisher()
    overlay.transition({ type: 'start' }, OFF, on('listening'), false)
    const listener = vi.fn()
    store.subscribe(listener)
    overlay.detectionFellBack(on('listening'), false, 'vad')
    overlay.detectionFellBack(on('listening'), false, 'vad')
    overlay.detectionFellBack(on('listening'), false, 'turn-model')
    expect(view().notice).toBe(LOUDNESS)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('names basic end-of-turn detection when only the turn model fell back', () => {
    const { overlay, view } = publisher()
    overlay.transition({ type: 'start' }, OFF, on('listening'), false)
    overlay.detectionFellBack(on('listening'), false, 'turn-model')
    expect(view().notice).toBe('Using basic end-of-turn detection')
  })

  it('says to use headphones while speaking cannot interrupt on speakers, and stops saying it when it can', () => {
    const { overlay, view } = publisher()
    overlay.transition({ type: 'start' }, OFF, on('listening'), false)
    overlay.headphonesNeededIs(true, on('listening'))
    expect(view().notice).toBe(HEADPHONES)
    overlay.headphonesNeededIs(false, on('listening'))
    expect(view().notice).toBeNull()
  })

  it('puts the loudness fallback before the headphones hint, and forgets both when the mode ends', () => {
    const { overlay, view } = publisher()
    overlay.transition({ type: 'start' }, OFF, on('listening'), false)
    overlay.headphonesNeededIs(true, on('listening'))
    overlay.detectionFellBack(on('listening'), false, 'vad')
    expect(view().notice).toBe(LOUDNESS)
    overlay.transition({ type: 'stop' }, on('listening'), OFF, false)
    overlay.transition({ type: 'start' }, OFF, on('listening'), false)
    expect(view().notice).toBeNull()
  })
})

// Review P4 B-4: one writer of the notice, in a stated order.
describe('noticeOf', () => {
  it.each([
    [{ answerNeeded: true, paused: 'The microphone stopped.', detection: 'Using basic end-of-turn detection', headphones: null }, 'Your answer is needed below.'],
    [{ answerNeeded: false, paused: 'The microphone stopped.', detection: 'Using basic end-of-turn detection', headphones: null }, 'The microphone stopped.'],
    [{ answerNeeded: false, paused: null, detection: 'Using basic end-of-turn detection', headphones: null }, 'Using basic end-of-turn detection'],
    [{ answerNeeded: false, paused: null, detection: null, headphones: null }, null],
    [{ answerNeeded: false, paused: null, detection: LOUDNESS, headphones: HEADPHONES }, LOUDNESS],
    [{ answerNeeded: false, paused: 'The microphone stopped.', detection: null, headphones: HEADPHONES }, 'The microphone stopped.'],
    [{ answerNeeded: false, paused: null, detection: null, headphones: HEADPHONES }, HEADPHONES],
  ])('%o gives %s', (parts, notice) => { expect(noticeOf(parts)).toBe(notice) })
})

describe('OverlayPublisher: the answer-needed notice', () => {
  it('shows it while a reply waits on the user, and the fallback notice again once it clears', () => {
    const { overlay, view } = publisher()
    overlay.transition({ type: 'start' }, OFF, on('listening'), false)
    overlay.detectionFellBack(on('listening'), false, 'turn-model')
    overlay.answerNeededIs(true, on('listening'))
    expect(view().notice).toBe('Your answer is needed below.')
    overlay.answerNeededIs(false, on('listening'))
    expect(view().notice).toBe('Using basic end-of-turn detection')
  })

  it('keeps it through a pause and after, while the reply still waits', () => {
    const { overlay, view } = publisher()
    overlay.transition({ type: 'start' }, OFF, on('listening'), false)
    overlay.answerNeededIs(true, on('listening'))
    overlay.transition({ type: 'failure', reason: 'mic' }, on('listening'), on('idle'), false)
    expect(view().notice).toBe('Your answer is needed below.')
    overlay.transition({ type: 'start' }, on('idle'), on('listening'), false)
    expect(view().notice).toBe('Your answer is needed below.')
    overlay.answerNeededIs(false, on('listening'))
    expect(view().notice).toBeNull()
  })

  it('says nothing while the conversation is off, and shows it once it starts', () => {
    const { overlay, view } = publisher()
    overlay.answerNeededIs(true, OFF)
    expect(view().notice).toBeNull()
    overlay.transition({ type: 'start' }, OFF, on('listening'), false)
    expect(view().notice).toBe('Your answer is needed below.')
  })
})

// Review P4 B-5: with nothing to take the turn, the pause says so; it is not the microphone.
describe('OverlayPublisher: no model ready', () => {
  it('a pause for that says no model is ready, not that the microphone stopped', () => {
    const { overlay, view } = publisher()
    overlay.transition({ type: 'failure', reason: 'unavailable' }, on('listening'), on('idle'), false)
    expect(view().notice).toMatch(/model/i)
    expect(view().notice).not.toBe('The microphone stopped.')
  })

  it('a refused Resume says the same, and the loop stays paused', () => {
    const { overlay, view } = publisher()
    overlay.transition({ type: 'failure', reason: 'mic' }, on('listening'), on('idle'), false)
    expect(view().notice).toBe('The microphone stopped.')
    overlay.cannotListen(on('idle'))
    expect(view().notice).toMatch(/model/i)
    expect(view().phase).toBe('idle')
  })
})

// Review P5 B-3: a filler is sound, not the reply being heard: no caption, and the label does not turn to Speaking.
describe('OverlayPublisher: a filler', () => {
  it('is not the reply being heard: no caption, and Thinking once the tool is done', () => {
    const { overlay, view } = publisher()
    overlay.transition({ type: 'message-sent' }, on('transcribing'), on('generating'), false)
    overlay.relabel(on('generating'), true)
    expect(view().label).toBe('tool')
    overlay.speech({ readingId: 'r', kind: 'filler', state: 'start' }, on('generating'), true)
    overlay.speech({ readingId: 'r', kind: 'filler', word: 'Let', at: 0, piece: 'Let me check that.', rate: 1, estimated: false }, on('generating'), true)
    expect(view().assistantCaption).toBeNull()
    overlay.relabel(on('generating'), false)
    expect(view().label).toBe('thinking')
  })
})
