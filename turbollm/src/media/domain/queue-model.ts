// One FIFO queue per media host (MGEN-C-012, MGEN-C-020, MGEN-C-021, MGEN-C-022, MGEN-C-103): jobs start in
// acceptance order, one at a time; jobs-ahead counts every job before it (the running one included); the limit counts
// queued plus running jobs; a request key is unique per credential for the life of the job record.

export type SubmitAnswer = { id: string; ahead: number } | { refused: 'queue_full' }

export class QueueModel {
  private readonly order: string[] = []
  private readonly keys = new Map<string, string>()

  constructor(private readonly options: { maxJobs: number }) {}

  get length(): number {
    return this.order.length
  }

  /** The job already submitted under this credential's request key, if any. */
  existing(credential: string, requestKey: string | undefined): string | null {
    return requestKey === undefined ? null : (this.keys.get(keyOf(credential, requestKey)) ?? null)
  }

  submit(id: string, credential: string, requestKey?: string): SubmitAnswer {
    const repeat = this.existing(credential, requestKey)
    if (repeat !== null) return { id: repeat, ahead: this.aheadOf(repeat) }
    if (this.order.length >= this.options.maxJobs) return { refused: 'queue_full' }
    this.order.push(id)
    if (requestKey !== undefined) this.keys.set(keyOf(credential, requestKey), id)
    return { id, ahead: this.order.length - 1 }
  }

  /** Remembers a request key for a job record restored from storage (its key stays unique for the record's life). */
  remember(id: string, credential: string, requestKey: string): void {
    this.keys.set(keyOf(credential, requestKey), id)
  }

  remove(id: string): void {
    const index = this.order.indexOf(id)
    if (index >= 0) this.order.splice(index, 1)
  }

  running(): string | null {
    return this.order[0] ?? null
  }

  /** Jobs before this one; 0 for the running job and for a job no longer in the queue. */
  aheadOf(id: string): number {
    return Math.max(0, this.order.indexOf(id))
  }

  jobs(): readonly string[] {
    return this.order
  }
}

function keyOf(credential: string, requestKey: string): string {
  return JSON.stringify([credential, requestKey])
}
