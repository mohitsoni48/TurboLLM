// The shipped classifier runtime (SF-1; plan section 5.4): nsfw-classifier-child.ts in a child Node process started at the lowest
// OS priority and tied to the daemon (util/tether), so judging never competes with the chat model or a render for the
// CPU, and a daemon that dies takes it along. One process per loaded classifier; `unload` ends it. A frame's score is
// asked over a JSON line; an aborted score ends the process, so a stalled model never keeps running.
import type { ChildProcess } from 'node:child_process'
import { constants, setPriority } from 'node:os'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { spawnTethered } from '../../../util/tether'
import type { ClassifierManifest, ClassifierRuntime, LoadedClassifier, RgbFrame } from './classifier-runtime'

const SOURCE = import.meta.url.endsWith('.ts')
const CHILD = fileURLToPath(new URL(`./nsfw-classifier-child${SOURCE ? '.ts' : '.js'}`, import.meta.url))

type Waiter = { resolve: (answer: Record<string, unknown>) => void; reject: (error: Error) => void }

export class OnnxClassifierRuntime implements ClassifierRuntime {
  async load(modelPath: string, manifest: ClassifierManifest): Promise<LoadedClassifier> {
    const child = new ChildClassifier()
    try {
      await child.ask({ load: { modelPath, manifest } })
    } catch (error) {
      child.end()
      throw error
    }
    return child
  }
}

class ChildClassifier implements LoadedClassifier {
  private readonly child: ChildProcess
  private readonly waiting = new Map<number, Waiter>()
  private nextId = 1
  private ended: Error | null = null

  constructor() {
    const args = SOURCE ? ['--import', 'tsx', CHILD] : [CHILD]
    // 'extract' ends the process with the daemon, like the other short-lived helpers the media store runs.
    this.child = spawnTethered(process.execPath, args, { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true }, { kind: 'extract' })
    if (this.child.pid !== undefined) lowestPriority(this.child.pid)
    createInterface({ input: this.child.stdout as NodeJS.ReadableStream }).on('line', (line) => this.answered(line))
    this.child.once('exit', () => this.fail(new Error('the classifier process ended')))
    this.child.once('error', (error) => this.fail(error))
  }

  async score(frame: RgbFrame, signal?: AbortSignal): Promise<number> {
    const channels = frame.data.length / (frame.width * frame.height)
    const data = Buffer.from(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength).toString('base64')
    const onAbort = () => this.end()
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const answer = await this.ask({ frame: { width: frame.width, height: frame.height, channels, data } })
      return typeof answer.score === 'number' ? answer.score : Number.NaN
    } finally {
      signal?.removeEventListener('abort', onAbort)
    }
  }

  async unload(): Promise<void> {
    this.end()
  }

  ask(request: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (this.ended) return Promise.reject(this.ended)
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject })
      this.child.stdin?.write(`${JSON.stringify({ id, ...request })}\n`)
    })
  }

  end(): void {
    this.fail(new Error('the classifier was let go'))
    this.child.stdin?.end()
    this.child.kill('SIGKILL')
  }

  private answered(line: string): void {
    let answer: Record<string, unknown>
    try {
      answer = JSON.parse(line) as Record<string, unknown>
    } catch (error) {
      console.warn(`[media] nsfw classifier answered no JSON: ${error instanceof Error ? error.message : String(error)}`)
      return
    }
    const waiter = this.waiting.get(Number(answer.id))
    if (!waiter) return
    this.waiting.delete(Number(answer.id))
    if (answer.ok === true) waiter.resolve(answer)
    else waiter.reject(new Error(String(answer.error ?? 'the classifier failed')))
  }

  private fail(error: Error): void {
    this.ended ??= error
    for (const waiter of this.waiting.values()) waiter.reject(error)
    this.waiting.clear()
  }
}

/** The lowest scheduling priority the OS gives; a platform that refuses keeps the default. */
function lowestPriority(pid: number): void {
  try {
    setPriority(pid, constants.priority.PRIORITY_LOW)
  } catch (error) {
    console.warn(`[media] nsfw classifier priority not lowered: ${error instanceof Error ? error.message : String(error)}`)
  }
}
