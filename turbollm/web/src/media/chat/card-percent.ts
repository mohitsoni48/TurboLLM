// The card's percent (MGCH-C-031, MGCH-C-104): the highest percent seen, rounded down to a whole number, so the
// shown text and the progress bar never go back and agree with each other.

export interface CardPercent {
  /** The whole percent the card's text shows. */
  shown: number
  /** The whole percent the progress bar is at. */
  bar: number
}

export function nextCardPercent(previous: CardPercent | null, reported: number): CardPercent {
  const whole = Math.max(previous?.shown ?? 0, Math.floor(reported))
  return { shown: whole, bar: whole }
}
