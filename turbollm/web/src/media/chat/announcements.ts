// What a card's live region announces (MGCH-C-031.4): each change of state once, politely, never a step change, and
// nothing after the job's end.

export interface CardEvent {
  state: string
  step?: number
}

export interface Announcement {
  state: string
  politeness: 'polite' | 'assertive'
}

const END_STATES = new Set(['done', 'failed', 'cancelled', 'interrupted'])

/** Whether a job state is an end: the card's last word on the job. */
export function isEndState(state: string): boolean {
  return END_STATES.has(state)
}

/** The next announcement after `previous` (the last state announced, null for none) for one event, or null. */
export function nextAnnouncement(previous: string | null, event: CardEvent): Announcement | null {
  if (previous !== null && (previous === event.state || isEndState(previous))) return null
  return { state: event.state, politeness: 'polite' }
}

export function cardAnnouncements(events: readonly CardEvent[]): Announcement[] {
  const said: Announcement[] = []
  for (const event of events) {
    const next = nextAnnouncement(said.at(-1)?.state ?? null, event)
    if (next) said.push(next)
  }
  return said
}
