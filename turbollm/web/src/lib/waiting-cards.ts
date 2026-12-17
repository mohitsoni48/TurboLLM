// Which cards in the transcript still wait for the user's answer (ADR-500, P4-11, escalation X-4). A card that asks
// the user something (a routine's Confirm/Cancel) reports, while it is on screen, whether its buttons still ask. The
// voice overlay reads this so its "Your answer is needed below." goes away the moment the user answers, not at the
// next turn. A card is named by what it asks about (for a routine card, `create:<id>` or `update:<id>`), so the reply
// that holds its tool call can find it without a reference to the component.

export interface WaitingCards {
  /** A card is shown and none of its copies on screen asks any more. Unknown (never shown) is not settled. */
  isSettled(card: string): boolean
}

interface Report {
  card: string
  waiting: boolean
}

const reports = new Set<Report>()
const listeners = new Set<() => void>()
let picture: WaitingCards = pictureOf([])

export const waitingCards = {
  /** A card on screen says whether it still waits; the returned function withdraws that, when it leaves the screen. */
  report(card: string, waiting: boolean): () => void {
    const report: Report = { card, waiting }
    reports.add(report)
    changed()
    return () => {
      if (reports.delete(report)) changed()
    }
  },

  /** The cards as they are now: the same object until one of them changes (fit for `useSyncExternalStore`). */
  get(): WaitingCards {
    return picture
  },

  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
}

function changed(): void {
  picture = pictureOf([...reports])
  for (const listener of [...listeners]) listener()
}

function pictureOf(shown: readonly Report[]): WaitingCards {
  return {
    isSettled: (card) => {
      const copies = shown.filter((report) => report.card === card)
      return copies.length > 0 && copies.every((report) => !report.waiting)
    },
  }
}
