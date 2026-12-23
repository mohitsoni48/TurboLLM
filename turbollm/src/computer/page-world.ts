// Runs page-scripts.ts in a world of its own in each frame of a tab, out of reach of the page's scripts, so a page
// cannot change what TurboLLM reads about its elements. Cross-origin frames are other processes: the scan does not
// read them.
import type { CDPSession } from 'puppeteer-core'
import { pageNaming } from './page-scripts'

/** A function as source. The build may wrap inner functions in a naming helper the page does not have. */
export function sourceOf(fn: (...args: never[]) => unknown): string {
  return `function (...args) { const __name = (f) => f; return (${fn.toString()}).apply(this, args) }`
}

export const callOf = (fn: (...args: never[]) => unknown, ...args: unknown[]): string =>
  `(${sourceOf(fn)})(...${JSON.stringify(args)})`

/** A script to run on an element, given what `helper` returns as its first argument. */
export const helpedBy = (helper: () => unknown, fn: (...args: never[]) => unknown): string =>
  `function (...args) { return (${sourceOf(fn)}).call(this, (${sourceOf(helper)})(), ...args) }`

/** A call of a script that names controls: the naming goes with it, as its first argument. */
export const namingCallOf = (fn: (...args: never[]) => unknown, ...args: unknown[]): string =>
  `(${sourceOf(fn)})((${sourceOf(pageNaming)})(), ...${JSON.stringify(args)})`

interface FrameTree {
  frame: { id: string; loaderId: string }
  childFrames?: FrameTree[]
}

const framesOf = (tree: FrameTree): FrameTree['frame'][] => [tree.frame, ...(tree.childFrames ?? []).flatMap(framesOf)]

export class PageWorld {
  /** One context per document: a navigation gives a frame a new loader id. */
  private readonly contexts = new Map<string, number>()

  constructor(private readonly session: CDPSession) {}

  async contextsOfFrames(): Promise<number[]> {
    return [...(await this.contextsByFrame()).values()]
  }

  /** The context of each frame of this process, the main one first. */
  async contextsByFrame(): Promise<Map<string, number>> {
    const { frameTree } = await this.session.send('Page.getFrameTree')
    const found = new Map<string, number>()
    for (const { id, loaderId } of framesOf(frameTree as FrameTree)) {
      const key = `${id}:${loaderId}`
      let context = this.contexts.get(key)
      if (context === undefined) {
        const world = await this.session.send('Page.createIsolatedWorld', { frameId: id, worldName: 'turbollm' })
        context = world.executionContextId
        this.contexts.set(key, context)
      }
      found.set(id, context)
    }
    return found
  }

  async evaluate<T>(contextId: number, expression: string): Promise<T> {
    const reply = await this.session.send('Runtime.evaluate', { contextId, expression, returnByValue: true })
    if (reply.exceptionDetails) throw new Error('A page script failed.')
    return reply.result.value as T
  }

  /** The element an expression answers with, as a remote object, or null. */
  async object(contextId: number, expression: string): Promise<string | null> {
    const reply = await this.session.send('Runtime.evaluate', { contextId, expression })
    return reply.result.objectId ?? null
  }

  /** The element a function run on another element answers with, or null. */
  async elementFrom(objectId: string, functionDeclaration: string, ...args: unknown[]): Promise<string | null> {
    const reply = await this.session.send('Runtime.callFunctionOn', {
      objectId, functionDeclaration, arguments: args.map((value) => ({ value })),
    })
    if (reply.exceptionDetails) throw new Error('A page script failed.')
    return reply.result.objectId ?? null
  }

  async onObject<T>(objectId: string, fn: (...args: never[]) => unknown, ...args: unknown[]): Promise<T> {
    const reply = await this.session.send('Runtime.callFunctionOn', {
      objectId, functionDeclaration: sourceOf(fn), arguments: args.map((value) => ({ value })), returnByValue: true,
    })
    if (reply.exceptionDetails) throw new Error('A page script failed.')
    return reply.result.value as T
  }

  /** A context that stopped working is made again next time. */
  forget(): void {
    this.contexts.clear()
  }
}
