// The hands-free loop's machine, P2 slice (plan P2-17, arch §1.3): the microphone stays open between turns and a gate
// decides whether the speech worker listens. Each describe block is rows of that table; the rules kept from the first
// version (the mic never hears the reply, late events change nothing, stop leaves a streaming reply alone) keep tests.
import { describe, expect, it } from 'vitest'
import {
  CONVERSATION_OFF,
  applyConversation,
  reduceConversation,
  replyBeingWritten,
  replyIsRunning,
  type ConversationEvent,
  type ConversationPhase,
  type ConversationState,
} from './conversation-mode'

const on = (phase: ConversationPhase, cascade = true): ConversationState =>
  ({ on: true, phase, cascade, resumeTo: null, bargeIn: false })
/** A reply the user may interrupt by speaking (a cascade turn sent with barge-in allowed). */
const interruptible = (phase: 'generating' | 'speaking'): ConversationState => ({ ...on(phase), bargeIn: true })
/** That reply held while the user is heard over it. */
const held = (phase: 'ducked' | 'confirming', resumeTo: 'generating' | 'speaking'): ConversationState =>
  ({ ...on(phase), bargeIn: true, resumeTo })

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

describe('replyBeingWritten', () => {
  it.each([
    [on('generating'), true], [held('ducked', 'generating'), true], [held('confirming', 'generating'), true],
    [on('speaking'), false], [held('ducked', 'speaking'), false], [held('confirming', 'speaking'), false],
    [on('listening'), false], [on('capturing'), false], [CONVERSATION_OFF, false],
  ] as const)('%j: %s', (state, writing) => { expect(replyBeingWritten(state)).toBe(writing) })
})

describe('replyIsRunning', () => {
  it.each([
    ['generating', true], ['speaking', true], ['ducked', true], ['confirming', true],
    ['idle', false], ['listening', false], ['capturing', false], ['transcribing', false],
  ] as const)(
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

// Plan P3b-7 (arch 1.3, 4.5): the user speaking over a reply holds it (duck), the candidate is transcribed (confirming),
// and the verdict either resumes the reading or makes the words the next turn.
describe('whether the next reply may be interrupted by speaking (decided at message-sent)', () => {
  it('a cascade turn with barge-in allowed opens the barge-in gate', () => {
    expect(step(on('transcribing'), { type: 'message-sent', cascade: true, bargeInAllowed: true })).toEqual([
      interruptible('generating'),
      [{ type: 'set-gate', gate: 'barge-in' }, { type: 'commit-utterance' }],
    ])
  })

  it.each([
    ['barge-in not allowed', { cascade: true, bargeInAllowed: false }],
    ['a pure-voice turn', { cascade: false, bargeInAllowed: true }],
    ['the wiring saying nothing about barge-in', { cascade: true }],
  ] as const)('%s keeps the gate closed', (_, sent) => {
    const [state, effects] = step(on('transcribing'), { type: 'message-sent', ...sent })
    expect(state.bargeIn).toBe(false)
    expect(effects[0]).toEqual({ type: 'set-gate', gate: 'closed' })
  })
})

describe('speech over a reply that may be interrupted', () => {
  it.each(['generating', 'speaking'] as const)('while %s ducks the reading first and listens to the candidate', (phase) => {
    expect(step(interruptible(phase), { type: 'speech-start' })).toEqual([
      held('ducked', phase),
      [{ type: 'duck' }, { type: 'set-gate', gate: 'open' }],
    ])
  })

  it.each(['generating', 'speaking'] as const)('while %s on a reply that may not be interrupted changes nothing', (phase) => {
    expect(step(on(phase), { type: 'speech-start' })).toEqual([on(phase), []])
    expect(step(on(phase, false), { type: 'speech-start' })).toEqual([on(phase, false), []])
  })
})

describe('the held reply (ducked, confirming)', () => {
  it('the end of the candidate turn sends it to transcription, the reading still held', () => {
    expect(step(held('ducked', 'generating'), { type: 'turn-end' }))
      .toEqual([held('confirming', 'generating'), [{ type: 'transcribe-candidate' }]])
  })

  it.each(['ducked', 'confirming'] as const)('a reply that finishes streaming while %s resumes as read-only', (phase) => {
    expect(step(held(phase, 'generating'), { type: 'reply-done' })).toEqual([held(phase, 'speaking'), []])
  })

  it.each([['ducked', 'generating'], ['confirming', 'speaking']] as const)(
    'an empty candidate while %s resumes the reading (%s) and drops it', (phase, resumeTo) => {
      expect(step(held(phase, resumeTo), { type: 'clip-empty' })).toEqual([
        interruptible(resumeTo),
        [{ type: 'unduck' }, { type: 'discard-utterance' }, { type: 'set-gate', gate: 'barge-in' }],
      ])
    },
  )

  it.each(['echo', 'backchannel', 'non-speech'] as const)('a %s verdict resumes the reading and drops the candidate', (verdict) => {
    expect(step(held('confirming', 'speaking'), { type: 'cut-in', verdict, text: 'mm-hm' })).toEqual([
      interruptible('speaking'),
      [{ type: 'unduck' }, { type: 'discard-utterance' }, { type: 'set-gate', gate: 'barge-in' }],
    ])
  })

  // Review CR-2: a candidate ends on a short silence (the worker's held rule), so words in it may be only the start of
  // the user's turn ("Wait, um" ... "what about Tokyo?"). They interrupt, but are not sent: the same utterance goes on to
  // its judged end and is transcribed and sent whole, once.
  it('words over a reply still being written cut the reading, report it, stop the reply, and the turn goes on unsent', () => {
    const { state, effects } = run([{ type: 'cut-in', verdict: 'words', text: 'wait, um' }], held('confirming', 'generating'))
    expect(effects).toEqual(['interrupt-speech', 'report-heard', 'stop-reply', 'continue-turn'])
    expect(state).toEqual(on('capturing'))
  })

  it('words over a reply only being read do not stop a reply, and the turn goes on unsent', () => {
    expect(step(held('confirming', 'speaking'), { type: 'cut-in', verdict: 'words', text: 'stop there' })).toEqual([
      on('capturing'),
      [{ type: 'interrupt-speech' }, { type: 'report-heard' }, { type: 'continue-turn' }],
    ])
  })

  it('the words go on as one turn: its judged end is transcribed whole and sent once through message-sent', () => {
    const { state, effects } = run([
      { type: 'cut-in', verdict: 'words', text: 'wait, um' },
      { type: 'speech-start' },
      { type: 'turn-end' },
      { type: 'transcribed', text: 'wait, um, what about Tokyo?' },
      { type: 'message-sent', cascade: true, bargeInAllowed: false },
    ], held('confirming', 'generating'))
    expect(state).toEqual(on('generating'))
    expect(effects.filter((e) => e === 'send-turn')).toHaveLength(1)
    expect(effects.slice(-4)).toEqual(['transcribe', 'send-turn', 'set-gate closed', 'commit-utterance'])
  })

  it('a second verdict once the words moved the turn on changes nothing (arch 4.5 rule 6)', () => {
    const after = step(held('confirming', 'speaking'), { type: 'cut-in', verdict: 'words', text: 'wait' })[0]
    expect(step(after, { type: 'cut-in', verdict: 'words', text: 'wait' })).toEqual([after, []])
  })

  it.each([['ducked', 'generating'], ['confirming', 'speaking']] as const)(
    'a tap while %s cuts the reply like a tap over it and keeps the candidate as the start of the turn', (phase, resumeTo) => {
      const { state, effects } = run([{ type: 'interrupt' }], held(phase, resumeTo))
      expect(state).toEqual(on('capturing'))
      expect(effects).toEqual([
        'interrupt-speech', 'report-heard', ...(resumeTo === 'generating' ? ['stop-reply'] : []), 'set-gate open', 'begin-capture',
      ])
      expect(effects).not.toContain('discard-utterance')
    },
  )

  it.each([['ducked', 'generating'], ['confirming', 'generating'], ['confirming', 'speaking']] as const)(
    'Stop while %s (%s) cuts the reply, reports what was heard, drops the candidate and listens', (phase, resumeTo) => {
      const { state, effects } = run([{ type: 'stop-pressed' }], held(phase, resumeTo))
      expect(state).toEqual(on('listening'))
      expect(effects).toEqual([
        'interrupt-speech', 'report-heard', ...(resumeTo === 'generating' ? ['stop-reply'] : []), 'discard-utterance',
      ])
    },
  )

  it('E-48: a reply that ends while ducked resumes as read-only after an echo, and the loop listens after it', () => {
    const phases: ConversationPhase[] = []
    let state = interruptible('generating')
    const script: ConversationEvent[] = [
      { type: 'speech-start' }, { type: 'turn-end' }, { type: 'reply-done' },
      { type: 'cut-in', verdict: 'echo', text: 'the weather' }, { type: 'speak-done' },
    ]
    for (const event of script) {
      state = applyConversation(state, event)
      phases.push(state.phase)
    }
    expect(phases).toEqual(['ducked', 'confirming', 'confirming', 'speaking', 'listening'])
  })

  it('E-49: Stop while confirming never sends the candidate', () => {
    const { effects } = run([{ type: 'stop-pressed' }, { type: 'cut-in', verdict: 'words', text: 'late words' }], held('confirming', 'generating'))
    expect(effects).not.toContain('send-turn')
    expect(effects).toContain('discard-utterance')
  })

  it.each(['ducked', 'confirming'] as const)('start while %s stops the held reply and its candidate, then listens', (phase) => {
    expect(run([{ type: 'start' }], held(phase, 'generating')).effects)
      .toEqual(['stop-speaking', 'stop-reply', 'discard-utterance', 'open-mic', 'set-gate open'])
    expect(step(held(phase, 'speaking'), { type: 'start' })[0]).toEqual(on('listening'))
  })

  it.each(['ducked', 'confirming'] as const)('turning the mode off while %s drops everything', (phase) => {
    expect(step(held(phase, 'speaking'), { type: 'stop' })).toEqual([
      CONVERSATION_OFF,
      [{ type: 'discard-utterance' }, { type: 'stop-speaking' }, { type: 'close-mic' }],
    ])
  })

  it.each(['ducked', 'confirming'] as const)('a failure while %s pauses the loop with the mic closed, the reading let go on', (phase) => {
    expect(step(held(phase, 'generating'), { type: 'failure', reason: 'mic' }))
      .toEqual([on('idle'), [{ type: 'unduck' }, { type: 'close-mic' }]])
  })

  it.each([
    ['ducked', { type: 'send-failed' }], ['confirming', { type: 'send-failed' }],
    ['ducked', { type: 'reply-failed' }], ['confirming', { type: 'reply-failed' }],
  ] as const)('a reply still being written that fails while %s (%j) pauses the loop instead of resuming a dead reply', (phase, event) => {
    expect(step(held(phase, 'generating'), event)).toEqual([on('idle'), [{ type: 'unduck' }, { type: 'close-mic' }]])
  })

  it.each([{ type: 'send-failed' }, { type: 'reply-failed' }, { type: 'speak-failed' }] as const)(
    'a late %j for a reply already written changes nothing while it is held', (event) => {
      expect(step(held('confirming', 'speaking'), event)).toEqual([held('confirming', 'speaking'), []])
    },
  )

  it('a reading that breaks off while held is not a failure yet: a requeue duck cancels the engine on purpose', () => {
    expect(step(held('ducked', 'generating'), { type: 'speak-failed' })).toEqual([held('ducked', 'generating'), []])
  })

  it('a held reply asks for no filler, and a stray event while held changes nothing', () => {
    const strays: Array<[ConversationState, ConversationEvent]> = [
      [held('ducked', 'generating'), { type: 'tool-start', replyId: 'a1' }],
      [held('ducked', 'generating'), { type: 'speech-start' }],
      [held('confirming', 'generating'), { type: 'turn-end' }],
      [held('ducked', 'speaking'), { type: 'speak-done' }],
      [held('confirming', 'speaking'), { type: 'transcribed', text: 'late' }],
      [held('ducked', 'generating'), { type: 'message-sent', cascade: true, bargeInAllowed: true }],
    ]
    for (const [state, event] of strays) expect(step(state, event)).toEqual([state, []])
  })

  // Review P3b F-3, escalation E-1 option (a): the user who keeps talking while the cut-in is judged gets one turn
  // with every word. The pending judgement is dropped (the wiring aborts it and keeps the utterance growing), the
  // reading stays held, and the whole utterance is judged once at its next turn end.
  it.each(['generating', 'speaking'] as const)('E-1: speech while the cut-in is judged goes back to ducked, the reading still held (%s)', (reply) => {
    expect(step(held('confirming', reply), { type: 'speech-start' })).toEqual([held('ducked', reply), []])
  })

  it('E-1: a late verdict on the dropped judgement changes nothing', () => {
    const { state, effects } = run([
      { type: 'speech-start' }, { type: 'cut-in', verdict: 'backchannel', text: 'okay' },
    ], held('confirming', 'speaking'))
    expect(state).toEqual(held('ducked', 'speaking'))
    expect(effects).toEqual([])
  })

  it('E-1: the whole utterance is judged once at its next turn end', () => {
    const { state, effects } = run([{ type: 'speech-start' }, { type: 'turn-end' }], held('confirming', 'generating'))
    expect(state).toEqual(held('confirming', 'generating'))
    expect(effects).toEqual(['transcribe-candidate'])
  })
})

describe('arch 4.5 ordering', () => {
  it('rule 1: duck is the first effect of speech over a reply', () => {
    for (const phase of ['generating', 'speaking'] as const) {
      expect(step(interruptible(phase), { type: 'speech-start' })[1][0]).toEqual({ type: 'duck' })
    }
  })

  it('rule 2: the heard text is taken before it is reported, and the words go on as the turn last', () => {
    for (const event of [{ type: 'cut-in', verdict: 'words', text: 'wait' }, { type: 'stop-pressed' }, { type: 'interrupt' }] as const) {
      const { effects } = run([event], held('confirming', 'generating'))
      expect(effects.indexOf('interrupt-speech')).toBeLessThan(effects.indexOf('report-heard'))
    }
    const { effects } = run([{ type: 'cut-in', verdict: 'words', text: 'wait' }], held('confirming', 'generating'))
    expect(effects.at(-1)).toBe('continue-turn')
  })

  it('rule 6: a cut-in verdict for a candidate the loop already let go of changes nothing', () => {
    const phases = ['idle', 'listening', 'capturing', 'transcribing', 'generating', 'speaking'] as const
    for (const phase of phases) {
      for (const verdict of ['echo', 'words'] as const) {
        expect(step(on(phase), { type: 'cut-in', verdict, text: 'x' })).toEqual([on(phase), []])
      }
    }
    for (const phase of ['generating', 'speaking'] as const) {
      expect(step(interruptible(phase), { type: 'cut-in', verdict: 'words', text: 'x' })).toEqual([interruptible(phase), []])
    }
    expect(step(held('ducked', 'speaking'), { type: 'cut-in', verdict: 'words', text: 'x' })).toEqual([held('ducked', 'speaking'), []])
    expect(step(CONVERSATION_OFF, { type: 'cut-in', verdict: 'words', text: 'x' })).toEqual([CONVERSATION_OFF, []])
  })

  it('rule 6: after a tap moved a confirming reply on to capturing, the late verdict sends nothing', () => {
    const { state, effects } = run([{ type: 'interrupt' }, { type: 'cut-in', verdict: 'words', text: 'late' }], held('confirming', 'speaking'))
    expect(state.phase).toBe('capturing')
    expect(effects).not.toContain('send-turn')
  })
})
