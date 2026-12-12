// The hands-free loop's machine, P2 slice (plan P2-17, arch §1.3): the microphone stays open between turns and a gate
// decides whether the speech worker listens. Each describe block is rows of that table; the rules kept from the first
// version (the mic never hears the reply, late events change nothing, stop leaves a streaming reply alone) keep tests.
import { describe, expect, it } from 'vitest'
import {
  CONVERSATION_OFF,
  applyConversation,
  reduceConversation,
  replyIsRunning,
  type ConversationEvent,
  type ConversationPhase,
  type ConversationState,
} from './conversation-mode'

const on = (phase: ConversationPhase, cascade = true): ConversationState => ({ on: true, phase, cascade })

/** One event: [next state, effects]. */
function step(state: ConversationState, event: ConversationEvent) {
  const t = reduceConversation(state, event)
  return [t.state, t.effects] as const
}

function run(script: ConversationEvent[], from: ConversationState = CONVERSATION_OFF) {
  let state = from
  const effects: string[] = []
  for (const event of script) {
    const t = reduceConversation(state, event)
    state = t.state
    effects.push(...t.effects.map((e) => (e.type === 'set-gate' ? `set-gate ${e.gate}` : e.type)))
  }
  return { state, effects }
}

const TURN: ConversationEvent[] = [
  { type: 'start' },
  { type: 'speech-start' },
  { type: 'turn-end' },
  { type: 'transcribed', text: 'hello there' },
  { type: 'message-sent', cascade: true },
  { type: 'reply-done' },
  { type: 'speak-done' },
]

describe('a hands-free turn on the open microphone', () => {
  it('walks listening -> capturing -> transcribing -> generating -> speaking -> listening, the mode on throughout', () => {
    const phases: ConversationPhase[] = []
    let state = CONVERSATION_OFF
    for (const event of TURN) {
      state = applyConversation(state, event)
      expect(state.on).toBe(true)
      phases.push(state.phase)
    }
    expect(phases).toEqual(['listening', 'capturing', 'transcribing', 'transcribing', 'generating', 'speaking', 'listening'])
  })

  it('opens the mic once, closes the gate while the reply runs and reopens it only after the reply was read', () => {
    expect(run(TURN).effects).toEqual([
      'open-mic', 'set-gate open',
      'transcribe',
      'send-turn',
      'set-gate closed', 'commit-utterance',
      'set-gate open',
    ])
  })

  it('sends the transcribed text', () => {
    const [, effects] = step(on('transcribing'), { type: 'transcribed', text: 'hello there' })

    expect(effects).toEqual([{ type: 'send-turn', text: 'hello there' }])
  })

  it('remembers whether the turn in flight is a cascade turn', () => {
    expect(step(on('transcribing'), { type: 'message-sent', cascade: false })[0]).toEqual(on('generating', false))
  })

  it('never reopens the gate while the reply is still being read, so the mic cannot hear TurboLLM itself', () => {
    for (const event of TURN) {
      if (event.type === 'speak-done' || event.type === 'start') continue
      const [, effects] = step(on('speaking'), event)
      expect(effects).not.toContainEqual({ type: 'set-gate', gate: 'open' })
    }
  })
})

describe('start, from anywhere', () => {
  it('from off listens with the gate open', () => {
    expect(step(CONVERSATION_OFF, { type: 'start' })).toEqual([on('listening'), [{ type: 'open-mic' }, { type: 'set-gate', gate: 'open' }]])
  })

  it('while speaking stops the speech first', () => {
    expect(run([{ type: 'start' }], on('speaking')).effects).toEqual(['stop-speaking', 'open-mic', 'set-gate open'])
  })

  it('while a reply is being written stops it first', () => {
    expect(run([{ type: 'start' }], on('generating')).effects).toEqual(['stop-reply', 'open-mic', 'set-gate open'])
  })

  it('while capturing or transcribing drops that utterance first, so it is never sent twice', () => {
    for (const phase of ['capturing', 'transcribing'] as const) {
      expect(run([{ type: 'start' }], on(phase)).effects).toEqual(['discard-utterance', 'open-mic', 'set-gate open'])
    }
  })
})

describe('turning the mode off', () => {
  it('drops the utterance, stops the speech and closes the mic', () => {
    for (const phase of ['listening', 'capturing', 'transcribing', 'speaking', 'idle'] as const) {
      expect(step(on(phase), { type: 'stop' })).toEqual([
        CONVERSATION_OFF,
        [{ type: 'discard-utterance' }, { type: 'stop-speaking' }, { type: 'close-mic' }],
      ])
    }
  })

  it('leaves a reply that is still being written to finish: it is the normal chat again', () => {
    expect(run([{ type: 'stop' }], on('generating')).effects).not.toContain('stop-reply')
  })

  it('is a no-op when already off', () => {
    expect(step(CONVERSATION_OFF, { type: 'stop' })).toEqual([CONVERSATION_OFF, []])
  })
})

describe('the tap on the mic', () => {
  it('while listening starts capturing now', () => {
    expect(step(on('listening'), { type: 'interrupt' })).toEqual([on('capturing'), [{ type: 'begin-capture' }]])
  })

  it('from idle opens the mic and starts capturing', () => {
    expect(step(on('idle'), { type: 'interrupt' })).toEqual([on('capturing'), [{ type: 'open-mic' }, { type: 'begin-capture' }]])
  })

  it('while capturing changes nothing here (the wiring ends the turn)', () => {
    expect(step(on('capturing'), { type: 'interrupt' })).toEqual([on('capturing'), []])
  })

  it('while the reply is being read cuts the reading, reports what was heard, and listens to the user at once', () => {
    expect(run([{ type: 'interrupt' }], on('speaking')).effects)
      .toEqual(['interrupt-speech', 'report-heard', 'set-gate open', 'begin-capture'])
  })

  it('while the reply is being written also stops it, then listens (the mode stays on)', () => {
    const { state, effects } = run([{ type: 'interrupt' }], on('generating'))
    expect(state).toEqual(on('capturing'))
    expect(effects).toEqual(['interrupt-speech', 'report-heard', 'stop-reply', 'set-gate open', 'begin-capture'])
  })

  it('with the mode off does nothing', () => {
    expect(step(CONVERSATION_OFF, { type: 'interrupt' })).toEqual([CONVERSATION_OFF, []])
  })
})

describe('the utterance', () => {
  it('a turn-end, or the fallback recorder ending a clip, sends it to transcription', () => {
    for (const event of [{ type: 'turn-end' }, { type: 'clip-ended' }] as const) {
      expect(step(on('capturing'), event)).toEqual([on('transcribing'), [{ type: 'transcribe' }]])
    }
  })

  it('speech while transcribing goes back to capturing the same utterance', () => {
    expect(step(on('transcribing'), { type: 'speech-start' })).toEqual([on('capturing'), []])
  })

  it('an empty clip goes back to listening with the mic still open', () => {
    for (const phase of ['capturing', 'transcribing'] as const) {
      expect(step(on(phase), { type: 'clip-empty' })).toEqual([on('listening'), [{ type: 'discard-utterance' }]])
    }
  })

  it('a message sent from capturing (the audio route) or transcribing closes the gate and commits the utterance', () => {
    for (const phase of ['capturing', 'transcribing'] as const) {
      expect(step(on(phase), { type: 'message-sent', cascade: true })).toEqual([
        on('generating'),
        [{ type: 'set-gate', gate: 'closed' }, { type: 'commit-utterance' }],
      ])
    }
  })
})

describe('a failure ends the turn and closes the mic, never the mode', () => {
  const FAILURES: Array<[string, ConversationState, ConversationEvent]> = [
    ['a send refused after the message was handed over', on('generating'), { type: 'send-failed' }],
    ['a reply that never started or failed', on('generating'), { type: 'reply-failed' }],
    ['a reply that cannot be read aloud', on('generating'), { type: 'speak-failed' }],
    ['speech that broke off', on('speaking'), { type: 'speak-failed' }],
    ['the microphone', on('listening'), { type: 'failure', reason: 'mic' }],
    ['speech-to-text', on('transcribing'), { type: 'failure', reason: 'stt' }],
    ['the worker', on('capturing'), { type: 'failure', reason: 'worker' }],
  ]
  for (const [what, from, event] of FAILURES) {
    it(`${what}: phase idle, mode still on, mic closed`, () => {
      expect(step(from, event)).toEqual([on('idle'), [{ type: 'close-mic' }]])
    })
  }

  it('the next tap after a failed turn opens the mic for a fresh one', () => {
    const { state, effects } = run([{ type: 'failure', reason: 'mic' }, { type: 'interrupt' }], on('listening'))
    expect(state).toEqual(on('capturing'))
    expect(effects).toEqual(['close-mic', 'open-mic', 'begin-capture'])
  })
})

describe('stray events are ignored', () => {
  it('events for a phase that has moved on change nothing', () => {
    const late: Array<[ConversationPhase, ConversationEvent]> = [
      ['generating', { type: 'clip-empty' }],
      ['speaking', { type: 'clip-empty' }],
      ['generating', { type: 'speech-start' }],
      ['speaking', { type: 'turn-end' }],
      ['listening', { type: 'transcribed', text: 'late' }],
      ['capturing', { type: 'send-failed' }],
      ['transcribing', { type: 'send-failed' }],
      ['capturing', { type: 'reply-done' }],
      ['listening', { type: 'speak-done' }],
      ['idle', { type: 'message-sent', cascade: true }],
    ]
    for (const [phase, event] of late) expect(step(on(phase), event)).toEqual([on(phase), []])
  })

  it('nothing but start wakes a machine that is off', () => {
    for (const event of TURN.slice(1)) expect(step(CONVERSATION_OFF, event)).toEqual([CONVERSATION_OFF, []])
  })

  it('a reply-done for a reply the user already barged into does not change the capture', () => {
    const { state } = run([{ type: 'interrupt' }, { type: 'reply-done' }], on('generating'))
    expect(state).toEqual(on('capturing'))
  })
})

describe('Stop (the composer button or Esc) over a reply (P3a)', () => {
  it('while it is being written: cuts the reading, reports what was heard, stops the reply, listens', () => {
    const { state, effects } = run([{ type: 'stop-pressed' }], on('generating'))
    expect(state).toEqual(on('listening'))
    expect(effects).toEqual(['interrupt-speech', 'report-heard', 'stop-reply', 'set-gate open'])
  })

  it('while it is only being read: cuts the reading, reports what was heard, listens', () => {
    const { state, effects } = run([{ type: 'stop-pressed' }], on('speaking'))
    expect(state).toEqual(on('listening'))
    expect(effects).toEqual(['interrupt-speech', 'report-heard', 'set-gate open'])
  })

  it.each(['idle', 'listening', 'capturing', 'transcribing'] as const)('with no reply running (%s) changes nothing', (phase) => {
    expect(step(on(phase), { type: 'stop-pressed' })).toEqual([on(phase), []])
  })

  it('with the mode off changes nothing', () => {
    expect(step(CONVERSATION_OFF, { type: 'stop-pressed' })).toEqual([CONVERSATION_OFF, []])
  })

  it('takes the heard text before reporting it (arch 4.5 rule 2)', () => {
    for (const event of [{ type: 'stop-pressed' }, { type: 'interrupt' }] as const) {
      const { effects } = run([event], on('generating'))
      expect(effects.indexOf('interrupt-speech')).toBeLessThan(effects.indexOf('report-heard'))
    }
  })
})

describe('replyIsRunning', () => {
  it.each([['generating', true], ['speaking', true], ['idle', false], ['listening', false], ['capturing', false], ['transcribing', false]] as const)(
    '%s: %s', (phase, running) => { expect(replyIsRunning(phase)).toBe(running) },
  )
})

// Plan P5-4 (arch 1.3): a tool starting while the reply is written asks for one short filler.
describe('a tool starting during the reply', () => {
  it('while the reply is written asks for a filler for that reply, and stays generating', () => {
    expect(step(on('generating'), { type: 'tool-start', replyId: 'a1' })).toEqual([on('generating'), [{ type: 'say-filler', replyId: 'a1' }]])
  })

  it.each(['idle', 'listening', 'capturing', 'transcribing', 'speaking'] as const)('changes nothing in %s', (phase) => {
    expect(step(on(phase), { type: 'tool-start', replyId: 'a1' })).toEqual([on(phase), []])
  })

  it('changes nothing with the mode off', () => {
    expect(step(CONVERSATION_OFF, { type: 'tool-start', replyId: 'a1' })).toEqual([CONVERSATION_OFF, []])
  })
})
