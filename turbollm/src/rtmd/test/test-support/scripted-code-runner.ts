// The Code agent stand-in: a CodeSessionRunner (code-run-manager.ts) that streams a fixed turn through the run
// manager's sink, optionally setting a checklist and pausing at a named point until released. It stands where the
// built-in agent's runCodeSession would, so the Code routes, the run manager and the stream are the daemon's own.
import type { CodeSessionRunner } from '../../../code/code-run-manager'

export class ScriptedCodeRunner {
  private readonly pauses = new Map<string, { at: Promise<void>; reached: () => void; release: () => void; done: Promise<void> }>()
  private readonly plan: { pause?: string; todos?: boolean }[] = []
  turns = 0

  /** The next turn sets a checklist when `todos`, and pauses at `pause` after its first text. */
  next(step: { pause?: string; todos?: boolean }): this {
    this.plan.push(step)
    return this
  }

  reached(name: string): Promise<void> {
    return this.pause(name).at
  }

  release(name: string): void {
    this.pause(name).release()
  }

  private pause(name: string) {
    let entry = this.pauses.get(name)
    if (!entry) {
      let reached = () => {}
      let release = () => {}
      const at = new Promise<void>((resolve) => {
        reached = resolve
      })
      const done = new Promise<void>((resolve) => {
        release = resolve
      })
      entry = { at, reached, release, done }
      this.pauses.set(name, entry)
    }
    return entry
  }

  readonly runner: CodeSessionRunner = (async (params) => {
    this.turns++
    const step = this.plan.shift() ?? {}
    const { sink, signal } = params
    if (step.todos) sink({ event: 'todos', data: { todos: [{ content: 'Read the code', status: 'in_progress' }, { content: 'Write the fix', status: 'pending' }] } })
    sink({ event: 'delta', data: { delta: 'Working' } })
    if (step.pause) {
      const pause = this.pause(step.pause)
      pause.reached()
      await Promise.race([pause.done, new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))])
    }
    if (signal.aborted) return { finalText: '', contextUsed: 0, contextMax: 0, aborted: true }
    sink({ event: 'delta', data: { delta: ' on it.' } })
    return { finalText: 'Working on it.', contextUsed: 100, contextMax: 32_768, aborted: false }
  }) as CodeSessionRunner
}
