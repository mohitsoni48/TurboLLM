// Covers sensitive fields in saved page pictures. Where they are is read from the browser and painted over on the
// picture, so nothing in the page changes and nothing the page's scripts do can take the cover off.
import type { CDPSession, Page } from 'puppeteer-core'
import { sensitiveFields } from './action-target'
import { readTree, sideOfFrame } from './dom-reading'
import type { DomTree } from './dom-tree'
import type { PageWorld } from './page-world'
import { type Area, blackOut } from './png-cover'

const COVER_ATTEMPTS = 3
/** Around a covered field, for its edge. */
const COVER_MARGIN_PX = 2
const FRAME_TAGS = ['iframe', 'frame', 'object']
/** The browser's answer for an element that is not drawn: nothing of it is in a picture. */
const NOT_DRAWN = 'Could not compute box model.'

export interface PicturedTab {
  page: Page
  session: CDPSession
}

export class PictureCover {
  /** Fields once seen to hold secrets: a page that renames one afterwards does not uncover it. Kept by the session
   *  they were read over, as each process of a page numbers its own elements. */
  private readonly secrets = new WeakMap<CDPSession, Set<number>>()

  remember(session: CDPSession, nodeId: number): void {
    const known = this.secrets.get(session) ?? new Set<number>()
    this.secrets.set(session, known.add(nodeId))
  }

  /** The fields of the tree that are or were sensitive. */
  private secretsIn(session: CDPSession, tree: DomTree): number[] {
    for (const field of sensitiveFields(tree)) this.remember(session, field.id)
    return [...this.secrets.get(session) ?? []].filter((id) => tree.node(id))
  }

  /** The picture with every sensitive field black. Where they are is read before and after it is taken: a page whose
   *  fields will not hold still, or cannot be read, gives a black picture. */
  async picture(tab: PicturedTab, world: PageWorld, take: () => Promise<Uint8Array>): Promise<Uint8Array> {
    let picture: Uint8Array = new Uint8Array()
    for (let attempt = 0; attempt < COVER_ATTEMPTS; attempt++) {
      const before = await this.areas(tab, world).catch(() => null)
      picture = await take()
      const after = await this.areas(tab, world).catch(() => null)
      if (before && after && JSON.stringify(before) === JSON.stringify(after)) return blackOut(picture, before)
    }
    return blackOut(picture, 'all')
  }

  /** Where the sensitive fields are, in the picture's pixels. A cross-origin frame holding one is covered whole. */
  private async areas(tab: PicturedTab, world: PageWorld): Promise<Area[]> {
    const tree = await readTree(tab.session)
    const covered = this.secretsIn(tab.session, tree)
    covered.push(...await this.secretFrames(tab, tree, tab.session))
    if (covered.length === 0) return []
    const boxes: number[][] = []
    for (const id of covered) {
      const box = await this.boxOf(tab.session, id)
      if (box) boxes.push(box)
    }
    return this.inPixels(tab, world, boxes)
  }

  private async boxOf(session: CDPSession, backendNodeId: number): Promise<number[] | null> {
    try {
      return (await session.send('DOM.getBoxModel', { backendNodeId })).model.border
    } catch (error) {
      if ((error as Error).message.includes(NOT_DRAWN)) return null
      throw error
    }
  }

  private async inPixels(tab: PicturedTab, world: PageWorld, quads: number[][]): Promise<Area[]> {
    const { cssVisualViewport: view } = await tab.session.send('Page.getLayoutMetrics')
    const [main] = await world.contextsOfFrames()
    // Read in a world of its own, where the page cannot redefine it. It includes the browser's zoom.
    const scale = await world.evaluate<number>(main, 'devicePixelRatio') * view.scale
    const pixel = (value: number, offset: number, margin: number) => (value - offset + margin) * scale
    return quads.map((q) => {
      const [xs, ys] = [[q[0], q[2], q[4], q[6]], [q[1], q[3], q[5], q[7]]]
      return {
        left: pixel(Math.min(...xs), view.offsetX, -COVER_MARGIN_PX),
        top: pixel(Math.min(...ys), view.offsetY, -COVER_MARGIN_PX),
        right: pixel(Math.max(...xs), view.offsetX, COVER_MARGIN_PX),
        bottom: pixel(Math.max(...ys), view.offsetY, COVER_MARGIN_PX),
      }
    })
  }

  /** The cross-origin frame elements with a sensitive field somewhere inside. */
  private async secretFrames(tab: PicturedTab, tree: DomTree, session: CDPSession): Promise<number[]> {
    const found: number[] = []
    for (const element of tree.elements()) {
      if (!element.frameId || element.content || !FRAME_TAGS.includes(element.tag)) continue
      if (await this.holdsSecrets(tab, element.frameId, session)) found.push(element.id)
    }
    return found
  }

  private async holdsSecrets(tab: PicturedTab, frameId: string, parent: CDPSession): Promise<boolean> {
    const side = sideOfFrame(tab.page, frameId, parent)
    if (!side) throw new Error('A frame of the page cannot be read.')
    const tree = await readTree(side.session)
    return this.secretsIn(side.session, tree).length > 0 || (await this.secretFrames(tab, tree, side.session)).length > 0
  }
}
