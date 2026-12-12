import { describe, expect, it } from 'vitest'
import { resolveConfirmTarget, type RoutineToolCall } from './RoutineConfirmToolCard'

const CREATED = 'Created routine "r1" (every day at 09:00) in status "pending_confirmation".'
const PREVIEW = 'PREVIEW (not applied): prompt "a" -> "b"'

function call(more: Partial<RoutineToolCall>): RoutineToolCall {
  return { name: 'create_routine', args: {}, status: 'done', ...more }
}

describe('resolveConfirmTarget, shared with the voice overlay', () => {
  it.each([
    ['a successful create', call({ result: CREATED }), { mode: 'create', routineId: 'r1' }],
    ['a create the daemon refused', call({ result: 'Error: no schedule' }), null],
    ['an update preview', call({ name: 'update_routine', args: { routineId: 'r1', prompt: 'b' }, result: PREVIEW }),
      { mode: 'update', routineId: 'r1' }],
    ['an update the model applied', call({
      name: 'update_routine', args: { routineId: 'r1', prompt: 'b', confirm: true }, result: 'Updated routine "r1".',
    }), null],
    ['a call still running', call({ status: 'pending' }), null],
  ] as const)('%s', (_what, toolCall, target) => {
    expect(resolveConfirmTarget(toolCall)).toEqual(target)
  })
})
