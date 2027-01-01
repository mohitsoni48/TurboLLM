// mgen_queue over the planned domain/queue-model.ts: FIFO start order, jobs-ahead, the limit and request keys.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { caseCriteria, seamClass, vectorTestName } from './test-support/vector-cases'
import { loadVectors, MGEN_VALUES } from './test-support/vectors'

type SubmitAnswer = { id: string; ahead: number } | { refused: 'queue_full' }

interface QueueModel {
  submit(id: string, credential: string, requestKey?: string): SubmitAnswer
  remove(id: string): void
  running(): string | null
  aheadOf(id: string): number
  readonly length: number
}

type QueueModelClass = new (options: { maxJobs: number }) => QueueModel

type QueueOp =
  | { op: 'submit'; job: string; credential: string; key?: string }
  | { op: 'fill'; count: number }
  | { op: 'end' | 'cancel'; job: string }

type VectorAnswer = { job: string; ahead: number } | { refused: 'queue_full' }

interface QueueOutcome {
  answers: VectorAnswer[]
  started: string[]
  ahead: Record<string, number>
  length: number
}

const vectors = loadVectors<{ ops: QueueOp[] }, QueueOutcome>('mgen_queue')

/** Drives one queue through the ops and observes it the way the vector does. */
class QueueRun {
  readonly answers: VectorAnswer[] = []
  readonly started: string[] = []
  private readonly waiting = new Set<string>()
  private filled = 0

  constructor(private readonly queue: QueueModel) {}

  apply(op: QueueOp): void {
    if (op.op === 'submit') this.answers.push(this.submit(op.job, op.credential, op.key))
    else if (op.op === 'fill') for (let i = 0; i < op.count; i++) this.submit(`fill-${++this.filled}`, 'owner')
    else this.remove(op.job)
    this.noteStart()
  }

  outcome(): QueueOutcome {
    const running = this.queue.running()
    const ahead = Object.fromEntries([...this.waiting].filter((id) => id !== running).map((id) => [id, this.queue.aheadOf(id)]))
    return { answers: this.answers, started: this.started, ahead, length: this.queue.length }
  }

  private submit(id: string, credential: string, key?: string): VectorAnswer {
    const answer = key === undefined ? this.queue.submit(id, credential) : this.queue.submit(id, credential, key)
    if ('refused' in answer) return answer
    if (answer.id === id) this.waiting.add(id)
    return { job: answer.id, ahead: answer.ahead }
  }

  private remove(id: string): void {
    this.queue.remove(id)
    this.waiting.delete(id)
  }

  private noteStart(): void {
    const running = this.queue.running()
    if (running !== null && this.started.at(-1) !== running) this.started.push(running)
  }
}

for (const entry of vectors.cases) {
  test(vectorTestName(vectors, entry), async () => {
    const QueueModel = await seamClass<QueueModelClass>('media/domain/queue-model.ts', 'QueueModel', caseCriteria(vectors, entry))
    const run = new QueueRun(new QueueModel({ maxJobs: MGEN_VALUES.queueMaxJobs }))

    for (const op of entry.input.ops) run.apply(op)

    assert.deepEqual(run.outcome(), entry.expect)
  })
}
