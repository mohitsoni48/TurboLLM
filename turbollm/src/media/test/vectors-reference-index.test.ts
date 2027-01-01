// mgen_reference_index over the planned domain/reference-rules.ts: a chat message's media item lives while any message
// references it, an unfinished job while any message references its job ID; listings hold each item once.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { caseCriteria, seamClass, vectorTestName } from './test-support/vector-cases'
import { loadVectors } from './test-support/vectors'

interface MediaItem {
  id: string
  origin: 'chat' | 'api'
}

interface ReferencingMessage {
  chat: string
  message: string
  shown: boolean
  refs: string[]
}

interface RoutineRun {
  chat: string
  routine: string
  started: number
}

interface ReleaseOutcome {
  deleted: string[]
  cancelled: string[]
}

interface ReferenceIndex {
  deleteChat(chat: string): ReleaseOutcome
  deleteMessage(chat: string, message: string): ReleaseOutcome
  retentionSweep(runsKept: number): ReleaseOutcome
  listed(): string[]
  running(): string[]
  itemsReferencedBy(chat: string): string[]
}

type ReferenceIndexClass = new (store: {
  items: MediaItem[]
  unfinishedJobs: string[]
  messages: ReferencingMessage[]
  routineRuns: RoutineRun[]
}) => ReferenceIndex

type StoreOp =
  | { op: 'delete_chat'; chat: string }
  | { op: 'delete_message'; chat: string; message: string }
  | { op: 'retention_sweep'; runs_kept: number }

interface VectorStore {
  items: MediaItem[]
  jobs: string[]
  messages: ReferencingMessage[]
  routine_runs?: RoutineRun[]
  ops: StoreOp[]
}

interface VectorOutcome {
  deleted: string[]
  cancelled: string[]
  listed: string[]
  running: string[]
  by_chat: Record<string, string[]>
}

const vectors = loadVectors<VectorStore, VectorOutcome>('mgen_reference_index')

function applyOp(index: ReferenceIndex, op: StoreOp): ReleaseOutcome {
  if (op.op === 'delete_chat') return index.deleteChat(op.chat)
  if (op.op === 'delete_message') return index.deleteMessage(op.chat, op.message)
  return index.retentionSweep(op.runs_kept)
}

const sorted = (ids: string[]): string[] => [...ids].sort()

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry), async () => {
    const ReferenceIndex = await seamClass<ReferenceIndexClass>('media/domain/reference-rules.ts', 'ReferenceIndex', caseCriteria(vectors, entry))
    const store = structuredClone(entry.input)
    const index = new ReferenceIndex({
      items: store.items,
      unfinishedJobs: store.jobs,
      messages: store.messages,
      routineRuns: store.routine_runs ?? [],
    })
    const deleted: string[] = []
    const cancelled: string[] = []

    for (const op of store.ops) {
      const released = applyOp(index, op)
      deleted.push(...sorted(released.deleted))
      cancelled.push(...sorted(released.cancelled))
    }

    const chats = [...new Set(entry.input.messages.map((message) => message.chat))]
    const byChat = Object.fromEntries(chats.map((chat) => [chat, sorted(index.itemsReferencedBy(chat))]))
    const remainingByChat = Object.fromEntries(Object.entries(byChat).filter(([chat]) => chat in entry.expect.by_chat))
    const removedChats = chats.filter((chat) => !(chat in entry.expect.by_chat))
    assert.deepEqual(
      { deleted, cancelled, listed: sorted(index.listed()), running: sorted(index.running()), by_chat: remainingByChat },
      entry.expect,
    )
    for (const chat of removedChats) assert.deepEqual(byChat[chat], [], `deleted chat ${chat} references no item any more`)
  })
}
