// The step limit and the limit on unusable replies in a row.
export const STEP_LIMIT = 50
export const INVALID_LIMIT = 3

export class RunBudget {
  /** Usable actions the model has chosen. */
  counted = 0
  private unusable = 0

  takeUnusable(): 'no-action' | null {
    this.unusable++
    return this.unusable >= INVALID_LIMIT ? 'no-action' : null
  }

  takeAction(): 'step-limit' | null {
    this.unusable = 0
    if (this.counted >= STEP_LIMIT) return 'step-limit'
    this.counted++
    return null
  }

  /** A finish is a usable reply that is not an action. */
  takeFinish(): void {
    this.unusable = 0
  }
}
