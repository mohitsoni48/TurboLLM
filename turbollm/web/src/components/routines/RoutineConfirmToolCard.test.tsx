import { act, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useSyncExternalStore, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveConfirmTarget, RoutineConfirmToolCard, type RoutineToolCall } from './RoutineConfirmToolCard'
import type { Routine } from '../../lib/routine-types'
import { waitingCards } from '../../lib/waiting-cards'
import { ANSWER_NEEDED_NOTICE, replyNeedsAnswer, type ReplyCall } from '../../lib/voice/reply-needs-answer'

const getRoutineMock = vi.fn<(id: string) => Promise<Routine>>()
const confirmRoutineMock = vi.fn<(id: string) => Promise<Routine>>()
vi.mock('../../lib/routine-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/routine-api')>()
  return {
    ...actual,
    getRoutine: (id: string) => getRoutineMock(id),
    confirmRoutine: (id: string) => confirmRoutineMock(id),
  }
})

const CREATED = 'Created routine "r1" (every day at 09:00) in status "pending_confirmation".'
const PREVIEW = 'PREVIEW (not applied): prompt "a" -> "b"'

function call(more: Partial<RoutineToolCall>): RoutineToolCall {
  return { name: 'create_routine', args: {}, status: 'done', ...more }
}

const created = call({ result: CREATED })
const updatePreview = call({ name: 'update_routine', args: { routineId: 'r1', prompt: 'b' }, result: PREVIEW })

function routine(overrides: Partial<Routine> = {}): Routine {
  return {
    id: 'r1', flavor: 'chat', status: 'pending_confirmation', prompt: 'a',
    scheduleDisplay: 'Runs daily at 9:00 AM', scheduleRule: { kind: 'daily', hour: 9, minute: 0 },
    nextFireAt: null, modelKey: 'model-a', agentId: 'agent-1', createdAt: '', updatedAt: '', ...overrides,
  }
}

function renderWithQueries(ui: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>)
}

function card(toolCall: RoutineToolCall) {
  return <RoutineConfirmToolCard call={toolCall} fallback={<p>generic tool card</p>} />
}

/** What the voice overlay will read once it follows the cards (the post-merge hookup in the chat screen). */
function AnswerNotice({ calls }: { calls: readonly ReplyCall[] }) {
  const cards = useSyncExternalStore(waitingCards.subscribe, waitingCards.get)
  return <p>{replyNeedsAnswer(calls, cards) ? ANSWER_NEEDED_NOTICE : 'nothing to answer'}</p>
}

beforeEach(() => {
  getRoutineMock.mockReset()
  confirmRoutineMock.mockReset()
})

describe('resolveConfirmTarget, shared with the voice overlay', () => {
  it.each([
    ['a successful create', call({ result: CREATED }), { mode: 'create', routineId: 'r1' }],
    ['a create the daemon refused', call({ result: 'Error: no schedule' }), null],
    ['an update preview', updatePreview, { mode: 'update', routineId: 'r1' }],
    ['an update the model applied', call({
      name: 'update_routine', args: { routineId: 'r1', prompt: 'b', confirm: true }, result: 'Updated routine "r1".',
    }), null],
    ['a call still running', call({ status: 'pending' }), null],
  ] as const)('%s', (_what, toolCall, target) => {
    expect(resolveConfirmTarget(toolCall)).toEqual(target)
  })
})

describe('the card tells the voice overlay whether it still waits for an answer', () => {
  it('waits while its buttons show, and is settled the moment the user cancels', async () => {
    getRoutineMock.mockResolvedValue(routine({ status: 'active' }))
    renderWithQueries(<>{card(updatePreview)}<AnswerNotice calls={[updatePreview]} /></>)
    await screen.findByText('Confirm this change')
    expect(screen.getByText(ANSWER_NEEDED_NOTICE)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }))
    expect(screen.getByText('nothing to answer')).toBeInTheDocument()
    expect(waitingCards.get().isSettled('update:r1')).toBe(true)
  })

  it('is settled once the user confirms a new routine', async () => {
    getRoutineMock.mockResolvedValue(routine())
    confirmRoutineMock.mockResolvedValue(routine({ status: 'active' }))
    renderWithQueries(card(created))
    await screen.findByText('Confirm this new routine')
    expect(waitingCards.get().isSettled('create:r1')).toBe(false)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^confirm/i })) })
    expect(waitingCards.get().isSettled('create:r1')).toBe(true)
  })

  it('is settled when the routine was already confirmed elsewhere and the plain tool card shows', async () => {
    getRoutineMock.mockResolvedValue(routine({ status: 'active' }))
    renderWithQueries(card(created))
    await screen.findByText('generic tool card')
    expect(waitingCards.get().isSettled('create:r1')).toBe(true)
  })

  it('stops reporting once it leaves the screen', async () => {
    getRoutineMock.mockResolvedValue(routine({ status: 'active' }))
    const { unmount } = renderWithQueries(card(created))
    await screen.findByText('generic tool card')
    unmount()
    expect(waitingCards.get().isSettled('create:r1')).toBe(false)
  })
})
