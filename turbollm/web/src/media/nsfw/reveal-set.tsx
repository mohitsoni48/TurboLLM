// What this tab has revealed (MGNB-C-006, MGNB-C-005; SF-6): item IDs, and job IDs whose previews were revealed (which
// reveals the job's results too). Held in React state above the routes, so it lasts while moving between chat and
// gallery in one tab and is gone in another tab or after a reload; never stored and never sent anywhere. Hide again on
// an item takes the item and its job out.
import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from 'react'

interface Revealed {
  items: ReadonlySet<string>
  jobs: ReadonlySet<string>
}

export interface RevealSet extends Revealed {
  revealItem(mediaId: string): void
  revealJob(jobId: string): void
  hide(mediaId: string | null, jobId: string | null): void
}

const NOTHING: Revealed = { items: new Set(), jobs: new Set() }

const RevealContext = createContext<RevealSet>({ ...NOTHING, revealItem: () => {}, revealJob: () => {}, hide: () => {} })

function withAdded(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  return set.has(id) ? set : new Set([...set, id])
}

function without(set: ReadonlySet<string>, id: string | null): ReadonlySet<string> {
  if (id === null || !set.has(id)) return set
  const next = new Set(set)
  next.delete(id)
  return next
}

export function RevealSetProvider({ children }: { children: ReactNode }) {
  const [revealed, setRevealed] = useState<Revealed>(NOTHING)
  const revealItem = useCallback((mediaId: string) => setRevealed((r) => ({ ...r, items: withAdded(r.items, mediaId) })), [])
  const revealJob = useCallback((jobId: string) => setRevealed((r) => ({ ...r, jobs: withAdded(r.jobs, jobId) })), [])
  const hide = useCallback((mediaId: string | null, jobId: string | null) => setRevealed((r) => ({ items: without(r.items, mediaId), jobs: without(r.jobs, jobId) })), [])
  const value = useMemo(() => ({ ...revealed, revealItem, revealJob, hide }), [revealed, revealItem, revealJob, hide])
  return <RevealContext.Provider value={value}>{children}</RevealContext.Provider>
}

export function useRevealSet(): RevealSet {
  return useContext(RevealContext)
}
