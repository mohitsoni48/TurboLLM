// Last-reference lifetime (MGEN-C-053, MGEN-C-108) over an in-memory model of chats: a chat-origin media item is
// deleted only when no remaining message references it, an unfinished job is cancelled only when no message
// references its job ID, and the referencing chat filter returns every item any message of the chat references.

export interface ReferencedItem {
  id: string
  origin: 'chat' | 'api' | string
}

export interface ReferencingMessage {
  chat: string
  message: string
  shown: boolean
  refs: string[]
}

export interface RoutineRun {
  chat: string
  routine: string
  started: number
}

export interface ReleaseOutcome {
  deleted: string[]
  cancelled: string[]
}

export class ReferenceIndex {
  private readonly items: Map<string, ReferencedItem>
  private readonly unfinished: Set<string>
  private messages: ReferencingMessage[]
  private routineRuns: RoutineRun[]

  constructor(store: { items: ReferencedItem[]; unfinishedJobs: string[]; messages: ReferencingMessage[]; routineRuns: RoutineRun[] }) {
    this.items = new Map(store.items.map((item) => [item.id, item]))
    this.unfinished = new Set(store.unfinishedJobs)
    this.messages = [...store.messages]
    this.routineRuns = [...store.routineRuns]
  }

  deleteChat(chat: string): ReleaseOutcome {
    return this.remove((message) => message.chat === chat)
  }

  deleteMessage(chat: string, message: string): ReleaseOutcome {
    return this.remove((each) => each.chat === chat && each.message === message)
  }

  /** Removes every routine run beyond the newest `runsKept` of its routine, with its conversation. */
  retentionSweep(runsKept: number): ReleaseOutcome {
    const pruned = new Set(prunedRuns(this.routineRuns, runsKept))
    this.routineRuns = this.routineRuns.filter((run) => !pruned.has(run.chat))
    return this.remove((message) => pruned.has(message.chat))
  }

  listed(): string[] {
    return [...this.items.keys()]
  }

  running(): string[] {
    return [...this.unfinished]
  }

  itemsReferencedBy(chat: string): string[] {
    const refs = new Set(this.messages.filter((message) => message.chat === chat).flatMap((message) => message.refs))
    return [...refs].filter((ref) => this.items.has(ref))
  }

  private remove(isRemoved: (message: ReferencingMessage) => boolean): ReleaseOutcome {
    const released = new Set(this.messages.filter(isRemoved).flatMap((message) => message.refs))
    this.messages = this.messages.filter((message) => !isRemoved(message))
    const stillReferenced = new Set(this.messages.flatMap((message) => message.refs))
    const orphaned = [...released].filter((ref) => !stillReferenced.has(ref))
    const deleted = orphaned.filter((ref) => this.items.get(ref)?.origin === 'chat')
    const cancelled = orphaned.filter((ref) => this.unfinished.has(ref))
    for (const id of deleted) this.items.delete(id)
    for (const id of cancelled) this.unfinished.delete(id)
    return { deleted, cancelled }
  }
}

/** The conversations of routine runs beyond the newest `runsKept` of each routine. */
export function prunedRuns(runs: readonly RoutineRun[], runsKept: number): string[] {
  const byRoutine = new Map<string, RoutineRun[]>()
  for (const run of runs) byRoutine.set(run.routine, [...(byRoutine.get(run.routine) ?? []), run])
  return [...byRoutine.values()].flatMap((list) =>
    [...list]
      .sort((a, b) => b.started - a.started)
      .slice(runsKept)
      .map((run) => run.chat),
  )
}
