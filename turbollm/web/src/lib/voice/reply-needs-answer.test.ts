import { describe, expect, it } from 'vitest'
import type { LiveToolCall, ToolCallRecord } from '../chat-types'
import { liveReplyCalls, replyNeedsAnswer, savedReplyCalls } from './reply-needs-answer'

describe('replyNeedsAnswer', () => {
  const call = (name: string, status: string, supersededPreview?: boolean) => ({ name, status, supersededPreview })

  it.each([
    ['a tool waiting for approval', [call('web_search', 'awaiting_approval')], true],
    ['a routine created and waiting for Confirm', [call('create_routine', 'done')], true],
    ['a routine update preview waiting for Confirm', [call('update_routine', 'done')], true],
    ['a routine preview a later apply superseded', [call('update_routine', 'done', true)], false],
    ['a routine call still running', [call('create_routine', 'pending')], false],
    ['a routine call that failed', [call('create_routine', 'error')], false],
    ['an ordinary tool that finished', [call('web_search', 'done')], false],
    ['no tool at all', [], false],
    ['one card among ordinary tools', [call('web_search', 'done'), call('create_routine', 'done')], true],
  ] as const)('%s: %s', (_what, calls, needed) => {
    expect(replyNeedsAnswer(calls)).toBe(needed)
  })
})

describe('the calls of a reply', () => {
  it('are the tool steps of a reply still streaming, with their status', () => {
    const live: LiveToolCall = { id: 't1', name: 'create_routine', args: {}, status: 'awaiting_approval' }
    expect(liveReplyCalls([{ kind: 'text', text: 'hi' }, { kind: 'tool', call: live }])).toEqual([
      { name: 'create_routine', status: 'awaiting_approval', supersededPreview: false },
    ])
  })

  it('are the saved tool calls of a finished reply, done or failed, with superseded previews marked', () => {
    const records: ToolCallRecord[] = [
      { id: 'a', name: 'update_routine', args: { routineId: 'r1' }, result: 'PREVIEW (not applied)' },
      { id: 'b', name: 'update_routine', args: { routineId: 'r1', confirm: true }, result: 'Updated' },
      { id: 'c', name: 'web_search', args: {}, error: 'offline' },
    ]
    expect(savedReplyCalls(records)).toEqual([
      { name: 'update_routine', status: 'done', supersededPreview: true },
      { name: 'update_routine', status: 'done', supersededPreview: false },
      { name: 'web_search', status: 'error', supersededPreview: false },
    ])
  })
})
