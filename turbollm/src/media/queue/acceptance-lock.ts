// One lock held by job acceptance (resolution through queue submit) and by model removal (busy check through delete),
// so no job is accepted against a model file being deleted (media-generation/workflows MGWF-C-031.7, MGWF-C-111).

export class AcceptanceLock {
  private turn: Promise<unknown> = Promise.resolve()

  /** Runs `step` once every earlier holder has finished. */
  hold<T>(step: () => Promise<T>): Promise<T> {
    const next = this.turn.then(step, step)
    this.turn = next.catch(() => undefined)
    return next
  }
}
