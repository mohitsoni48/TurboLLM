import { afterEach, describe, expect, it, vi } from 'vitest'
import { waitingCards } from './waiting-cards'

const reports: (() => void)[] = []
function report(card: string, waiting: boolean): () => void {
  const withdraw = waitingCards.report(card, waiting)
  reports.push(withdraw)
  return withdraw
}

afterEach(() => {
  for (const withdraw of reports.splice(0)) withdraw()
})

describe('waitingCards', () => {
  it('knows nothing of a card no one has shown', () => {
    expect(waitingCards.get().isSettled('create:r1')).toBe(false)
  })

  it('holds a card settled once it is shown with no answer left to give', () => {
    report('create:r1', false)
    expect(waitingCards.get().isSettled('create:r1')).toBe(true)
    expect(waitingCards.get().isSettled('update:r1')).toBe(false)
  })

  it('holds a card waiting while any copy of it on screen still asks', () => {
    report('update:r1', false)
    report('update:r1', true)
    expect(waitingCards.get().isSettled('update:r1')).toBe(false)
  })

  it('forgets a card once it leaves the screen', () => {
    const withdraw = report('create:r1', false)
    withdraw()
    expect(waitingCards.get().isSettled('create:r1')).toBe(false)
  })

  it('tells its listeners of each change, with a new picture each time', () => {
    const listener = vi.fn()
    const unsubscribe = waitingCards.subscribe(listener)
    const before = waitingCards.get()
    const withdraw = report('create:r1', true)
    withdraw()
    unsubscribe()
    report('create:r1', false)
    expect(listener).toHaveBeenCalledTimes(2)
    expect(waitingCards.get()).not.toBe(before)
  })

  it('gives the same picture while nothing changes', () => {
    expect(waitingCards.get()).toBe(waitingCards.get())
  })
})
