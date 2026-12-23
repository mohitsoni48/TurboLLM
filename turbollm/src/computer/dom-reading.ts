// Asks the browser itself for the document, the focused element and the element under a point. A cross-origin frame
// is another process, read over its own session.
import type { CDPSession, Frame, Page } from 'puppeteer-core'
import { frameIdOf } from './browser-tabs'
import { type DomNode, DomTree, type ProtocolNode } from './dom-tree'
import { PageWorld } from './page-world'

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
  /** The element as an object of TurboLLM's own world, and the part of the page it lives in. */
  objectId: string
  session: CDPSession
  world: PageWorld
}

/** The session of the frame with this id, when it is one of another process. */
export function sideOfFrame(page: Page, frameId: string, own: CDPSession): PageSide | null {
  const frame: Frame | undefined = page.frames().find((candidate) => frameIdOf(candidate) === frameId)
  // The library has no public name for a frame's session.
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

/** The node a click at the point would land on. */
export async function nodeAt(session: CDPSession, point: Point): Promise<number> {
  const { backendNodeId } = await session.send('DOM.getNodeForLocation', {
    x: Math.round(point.x), y: Math.round(point.y), includeUserAgentShadowDOM: false,
  })
  return backendNodeId
}

/** The focused element of a document or shadow root. */
async function activeIn(side: PageSide, root: DomNode, contextId: number): Promise<{ id: number; objectId: string } | null> {
  const { object } = await side.session.send('DOM.resolveNode', { backendNodeId: root.id, executionContextId: contextId })
  const reply = await side.session.send('Runtime.callFunctionOn', {
    objectId: object.objectId, functionDeclaration: 'function () { return this.activeElement }',
  })
  const { objectId } = reply.result
  return objectId ? { id: await nodeOfObject(side.session, objectId), objectId } : null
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
  let found: Focused | null = null
  for (;;) {
    const active = await activeIn(side, at.root, at.context)
    // Nothing focused inside: the key goes to the element whose tree this is.
    if (active === null) return found ?? 'nothing'
    const element = tree.node(active.id)
    if (!element) return null
    found = { tree, node: element, objectId: active.objectId, ...side }
    const inside = await within(side, element, at.context)
    if (!inside) break
    at = inside
  }
  const { node } = found
  if (!['iframe', 'frame', 'object'].includes(node.tag)) return found
  return node.frameId ? focusedInOtherProcess(page, node.frameId, side.session) : null
}

/** A frame of another process learns it has the focus from the key itself, and can move it then: with nothing focused
 *  inside, what the key will reach cannot be told. */
async function focusedInOtherProcess(page: Page, frameId: string, own: CDPSession): Promise<Focused | null> {
  const other = sideOfFrame(page, frameId, own)
  const inner = other ? await focusedElement(page, other) : null
  if (inner === null || inner === 'nothing') return null
  return ['body', 'html'].includes(inner.node.tag) ? null : inner
}
