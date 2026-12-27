// Runs page-scripts.ts in a world of its own in each frame of a tab, out of reach of the page's scripts, so a page
// cannot change what TurboLLM reads about its elements, and asks the browser itself for the document, the focused
// element and the one under a point. A cross-origin frame is another process, read over its own session.
import type { CDPSession, Frame, Page } from 'puppeteer-core'
import { frameIdOf } from './browser-tabs'
import { pageNaming } from './page-scripts'
import { type DomNode, DomTree, type ProtocolNode } from './risk'

/** A function as source. The build may wrap inner functions in a naming helper the page does not have. */
export function sourceOf(fn: (...args: never[]) => unknown): string {
  return `function (...args) { const __name = (f) => f; return (${fn.toString()}).apply(this, args) }`
}

export const callOf = (fn: (...args: never[]) => unknown, ...args: unknown[]): string =>
  `(${sourceOf(fn)})(...${JSON.stringify(args)})`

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

export interface Point {
  x: number
  y: number
}

/** One process's part of a page: the tab's own session, or that of a cross-origin frame. */
export interface PageSide {
  session: CDPSession
  world: PageWorld
}

export interface Focused {
  tree: DomTree
  node: DomNode
}

/** The session of the frame with this id, when it is one of another process. The library has no public name for it. */
export function sideOfFrame(page: Page, frameId: string, own: CDPSession): PageSide | null {
  const frame: Frame | undefined = page.frames().find((candidate) => frameIdOf(candidate) === frameId)
  const session = (frame as unknown as { client?: CDPSession } | undefined)?.client
  return session && session !== own ? { session, world: new PageWorld(session) } : null
}

const framesIn = (node: ProtocolNode): string[] => [
  ...(node.contentDocument && node.frameId ? [node.frameId] : []),
  ...[node.contentDocument, ...(node.children ?? []), ...(node.shadowRoots ?? [])].flatMap((n) => (n ? framesIn(n) : [])),
]

/** The document of one process's part of the page, with the names the browser computes for its elements. */
export async function readTree(session: CDPSession): Promise<DomTree> {
  const reply = await session.send('DOM.getDocument', { depth: -1, pierce: true })
  const root = reply.root as ProtocolNode
  const accessible = new Map<number, { name: string; description: string }>()
  for (const params of [{}, ...framesIn(root).map((frameId) => ({ frameId }))]) {
    const { nodes } = await session.send('Accessibility.getFullAXTree', params)
    for (const node of nodes) {
      if (node.backendDOMNodeId === undefined) continue
      accessible.set(node.backendDOMNodeId, {
        name: String(node.name?.value ?? ''), description: String(node.description?.value ?? ''),
      })
    }
  }
  return new DomTree(root, accessible)
}

/** The browser's own number for the element behind a remote object. */
export async function nodeOfObject(session: CDPSession, objectId: string): Promise<number> {
  const { node } = await session.send('DOM.describeNode', { objectId })
  return node.backendNodeId
}

/** The element a click at the point would land on. */
export async function nodeAt(session: CDPSession, point: Point): Promise<number> {
  const { backendNodeId } = await session.send('DOM.getNodeForLocation', {
    x: Math.round(point.x), y: Math.round(point.y), includeUserAgentShadowDOM: false,
  })
  return backendNodeId
}

/** The focused element of a document or shadow root. */
async function activeIn(side: PageSide, root: DomNode, contextId: number): Promise<number | null> {
  const { object } = await side.session.send('DOM.resolveNode', { backendNodeId: root.id, executionContextId: contextId })
  const reply = await side.session.send('Runtime.callFunctionOn', {
    objectId: object.objectId, functionDeclaration: 'function () { return this.activeElement }',
  })
  return reply.result.objectId ? nodeOfObject(side.session, reply.result.objectId) : null
}

/** The tree inside `element` that holds the focus, if it has one: a shadow root's, or a frame's of this process. */
async function within(side: PageSide, element: DomNode, context: number): Promise<{ root: DomNode; context: number } | null> {
  for (const shadow of element.shadow) {
    if (await activeIn(side, shadow, context) !== null) return { root: shadow, context }
  }
  const { content, frameId } = element
  if (!content || !frameId) return null
  const inner = (await side.world.contextsByFrame()).get(frameId)
  return inner === undefined ? null : { root: content, context: inner }
}

/** The element a key press reaches, followed through shadow roots and frames. 'nothing' when none has the focus,
 *  null when it cannot be told. */
export async function focusedElement(page: Page, side: PageSide): Promise<Focused | 'nothing' | null> {
  const tree = await readTree(side.session)
  const [context] = await side.world.contextsOfFrames()
  let at = { root: tree.root, context }
  let element: DomNode | null = null
  for (;;) {
    const active = await activeIn(side, at.root, at.context)
    // Nothing focused inside: the key goes to the element whose tree this is.
    if (active === null) return element ? { tree, node: element } : 'nothing'
    element = tree.node(active)
    if (!element) return null
    const inside = await within(side, element, at.context)
    if (!inside) break
    at = inside
  }
  if (!['iframe', 'frame', 'object'].includes(element.tag)) return { tree, node: element }
  const other = element.frameId ? sideOfFrame(page, element.frameId, side.session) : null
  return other ? focusedElement(page, other) : null
}
