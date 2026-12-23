// A document as the DOM protocol describes it, closed shadow roots and the documents of frames of this process
// included. The browser itself reports it, so nothing in it was computed by the page's scripts.

/** A node as the protocol reports it. A cross-origin frame is another process: its element is there without its
 *  document. */
export interface ProtocolNode {
  backendNodeId: number
  nodeType: number
  localName: string
  nodeValue: string
  attributes?: string[]
  frameId?: string
  shadowRootType?: string
  /** The slot this node is shown in, when it is a child of an element with a shadow root. */
  assignedSlot?: { backendNodeId: number }
  children?: ProtocolNode[]
  shadowRoots?: ProtocolNode[]
  contentDocument?: ProtocolNode
}

export interface DomNode {
  id: number
  tag: string
  kind: 'element' | 'text' | 'document' | 'shadow-root' | 'other'
  value: string
  attributes: Map<string, string>
  /** The element a shadow root hangs on or a frame's document is in, and otherwise the parent. */
  parent: DomNode | null
  children: DomNode[]
  shadow: DomNode[]
  slotId?: number
  /** A frame element's document, when the frame is of this process. */
  content: DomNode | null
  /** Of a frame element: the frame it holds. */
  frameId?: string
}

/** What the browser computes for assistive technology, by node. */
export type Accessible = ReadonlyMap<number, { name: string; description: string }>

const NODE_KINDS: Record<number, DomNode['kind']> = { 1: 'element', 3: 'text', 9: 'document', 11: 'shadow-root' }

function pairs(flat: readonly string[]): Map<string, string> {
  const found = new Map<string, string>()
  for (let i = 0; i + 1 < flat.length; i += 2) found.set(flat[i], flat[i + 1])
  return found
}

export class DomTree {
  private readonly byId = new Map<number, DomNode>()
  readonly root: DomNode

  constructor(root: ProtocolNode, readonly accessible: Accessible) {
    this.root = this.build(root, null)
  }

  private build(source: ProtocolNode, parent: DomNode | null): DomNode {
    const node: DomNode = {
      id: source.backendNodeId,
      tag: source.localName,
      kind: NODE_KINDS[source.nodeType] ?? 'other',
      value: source.nodeValue,
      attributes: pairs(source.attributes ?? []),
      parent,
      children: [],
      shadow: [],
      content: null,
      ...(source.frameId ? { frameId: source.frameId } : {}),
      ...(source.assignedSlot ? { slotId: source.assignedSlot.backendNodeId } : {}),
    }
    this.byId.set(node.id, node)
    node.children = (source.children ?? []).map((child) => this.build(child, node))
    // The browser's own shadow trees are the insides of its controls, not of the page.
    node.shadow = (source.shadowRoots ?? []).filter((r) => r.shadowRootType !== 'user-agent').map((r) => this.build(r, node))
    node.content = source.contentDocument ? this.build(source.contentDocument, node) : null
    return node
  }

  node(id: number): DomNode | null {
    return this.byId.get(id) ?? null
  }

  elements(): DomNode[] {
    return [...this.byId.values()].filter((node) => node.kind === 'element')
  }
}

/** The element and every element around it, in its own document, as the markup nests them. */
export function ancestry(node: DomNode): DomNode[] {
  const found: DomNode[] = []
  for (let at: DomNode | null = node; at && at.kind !== 'document'; at = at.parent) {
    if (at.kind === 'element') found.push(at)
  }
  return found
}

/** Every element a click or key on `node` passes through: a node shown in a slot goes by way of the slot. Where the
 *  browser did not say which slot, every element of the host's shadow tree counts as passed. */
export function eventPath(tree: DomTree, node: DomNode): DomNode[] {
  const found = new Set<DomNode>()
  const passed = new Set<DomNode>()
  let at: DomNode | null = node
  while (at && at.kind !== 'document' && !passed.has(at)) {
    passed.add(at)
    if (at.kind === 'element') found.add(at)
    const slot: DomNode | null = at.slotId === undefined ? null : tree.node(at.slotId)
    for (const inside of unknownSlot(at, slot)) found.add(inside)
    at = slot ?? at.parent
  }
  return [...found]
}

/** The elements of the host's shadow tree, when `node` is shown in one of them and it is not known which. */
function unknownSlot(node: DomNode, slot: DomNode | null): DomNode[] {
  if (slot || node.kind === 'shadow-root' || !node.parent) return []
  return node.parent.shadow.flatMap(below).filter((inside) => inside.kind === 'element')
}

/** The document or shadow root whose ids and forms the node is among. */
export function scopeOf(node: DomNode): DomNode {
  let at = node
  while (at.parent && at.kind !== 'document' && at.kind !== 'shadow-root') at = at.parent
  return at
}

/** Every node under `node`, shadow trees included, frames' documents not. */
export function below(node: DomNode): DomNode[] {
  return [...node.shadow, ...node.children].flatMap((child) => [child, ...below(child)])
}
