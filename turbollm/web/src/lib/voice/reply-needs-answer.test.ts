import { describe, expect, it } from 'vitest'
import type { LiveToolCall, ToolCallRecord } from '../chat-types'
import { liveReplyCalls, replyNeedsAnswer, savedReplyCalls, type ReplyCall } from './reply-needs-answer'

const CREATED = 'Created routine "r1" (every day at 09:00) in status "pending_confirmation".'
const PREVIEW = 'PREVIEW (not applied): prompt "a" -> "b"'

function call(name: string, status: ReplyCall['status'], more: Partial<ReplyCall> = {}): ReplyCall {
  return { name, status, args: {}, ...more }
}

const created = call('create_routine', 'done', { result: CREATED })
const updatePreview = call('update_routine', 'done', { args: { routineId: 'r1', prompt: 'b' }, result: PREVIEW })

describe('replyNeedsAnswer', () => {
  it.each([
    ['a tool waiting for approval', [call('web_search', 'awaiting_approval')], true],
    ['a routine created and waiting for Confirm', [created], true],
    ['a routine update preview waiting for Confirm', [updatePreview], true],
    ['a routine preview a later apply superseded', [{ ...updatePreview, supersededPreview: true }], false],
    ['a routine update the model already applied', [call('update_routine', 'done', {
      args: { routineId: 'r1', prompt: 'b', confirm: true }, result: 'Updated routine "r1".',
    })], false],
    ['a routine create the daemon refused', [call('create_routine', 'done', { result: 'Error: no schedule' })], false],
    ['a routine call still running', [call('create_routine', 'pending')], false],
    ['a routine call that failed', [call('create_routine', 'error')], false],
    ['an ordinary tool that finished', [call('web_search', 'done', { result: CREATED })], false],
    ['no tool at all', [], false],
    ['one card among ordinary tools', [call('web_search', 'done'), created], true],
  ] as const)('%s: %s', (_what, calls, needed) => {
    expect(replyNeedsAnswer(calls)).toBe(needed)
  })
})

describe('replyNeedsAnswer, as the cards on screen report', () => {
  const settled = (...cards: string[]) => ({ isSettled: (card: string) => cards.includes(card) })

  it('no longer waits for a routine card the user has answered', () => {
    expect(replyNeedsAnswer([created], settled('create:r1'))).toBe(false)
    expect(replyNeedsAnswer([updatePreview], settled('update:r1'))).toBe(false)
  })

  it('still waits for a card that has not answered yet, or that reported nothing (not on screen yet)', () => {
    expect(replyNeedsAnswer([created], settled('update:r1'))).toBe(true)
    expect(replyNeedsAnswer([created], settled())).toBe(true)
  })

  it('still waits for a tool approval whatever the cards say', () => {
    expect(replyNeedsAnswer([call('create_routine', 'awaiting_approval')], settled('create:r1'))).toBe(true)
  })
})

describe('the calls of a reply', () => {
  it('are the tool steps of a reply still streaming, with their status, arguments and result', () => {
    const live: LiveToolCall = { id: 't1', name: 'create_routine', args: { a: 1 }, status: 'done', result: CREATED }
    expect(liveReplyCalls([{ kind: 'text', text: 'hi' }, { kind: 'tool', call: live }])).toEqual([
      { name: 'create_routine', status: 'done', args: { a: 1 }, result: CREATED, supersededPreview: false },
    ])
  })

  it('are the saved tool calls of a finished reply, done or failed, with superseded previews marked', () => {
    const records: ToolCallRecord[] = [
      { id: 'a', name: 'update_routine', args: { routineId: 'r1' }, result: 'PREVIEW (not applied)' },
      { id: 'b', name: 'update_routine', args: { routineId: 'r1', confirm: true }, result: 'Updated' },
      { id: 'c', name: 'web_search', args: {}, error: 'offline' },
    ]
    expect(savedReplyCalls(records)).toEqual([
      { name: 'update_routine', status: 'done', args: { routineId: 'r1' }, result: 'PREVIEW (not applied)', supersededPreview: true },
      { name: 'update_routine', status: 'done', args: { routineId: 'r1', confirm: true }, result: 'Updated', supersededPreview: false },
      { name: 'web_search', status: 'error', args: {}, result: undefined, supersededPreview: false },
    ])
  })
})
