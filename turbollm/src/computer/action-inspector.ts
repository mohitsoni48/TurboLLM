// What an action of the agent's would act on as the browser reports it now, and where a click would be made.
import type { CDPSession, Page } from 'puppeteer-core'
import { clickTarget, fieldTarget, keyTarget, landsOn, NOTHING, UNREADABLE } from './action-target'
import { focusedElement, nodeAt, nodeOfObject, type Point, readTree } from './dom-reading'
import { ignore } from './ignore'
import { elementFor } from './page-scripts'
import { callOf, type PageWorld } from './page-world'
import type { ActionTarget, PageAction } from './ports'

/** The element behind a ref of the last observation. */
export interface Found {
  world: PageWorld
  objectId: string
}

export interface InspectedTab {
  page: Page
  session: CDPSession
  world: PageWorld
  /** The frame context each ref of the last observation lives in. */
  refs: ReadonlyMap<string, number>
}

export async function findRef({ world, refs }: InspectedTab, ref: string): Promise<Found | null> {
  const context = refs.get(ref)
  if (context === undefined) return null
  const objectId = await world.object(context, callOf(elementFor, ref))
  return objectId ? { world, objectId } : null
}

/** Where a click on the element would be made, with the element scrolled into view. */
export async function middleOf(session: CDPSession, { objectId }: Found): Promise<Point | null> {
  await session.send('DOM.scrollIntoViewIfNeeded', { objectId }).catch(ignore)
  const reply = await session.send('DOM.getContentQuads', { objectId }).catch(() => null)
  const quad = reply?.quads[0]
  return quad ? { x: (quad[0] + quad[4]) / 2, y: (quad[1] + quad[5]) / 2 } : null
}

/** Whether a click at the point would reach the element, and not something laid over it. */
export async function reachesAt(session: CDPSession, found: Found, point: Point): Promise<boolean> {
  const tree = await readTree(session)
  const element = tree.node(await nodeOfObject(session, found.objectId))
  const hit = tree.node(await nodeAt(session, point))
  return !!element && !!hit && landsOn(tree, element, hit)
}

async function focusedTarget(tab: InspectedTab): Promise<ActionTarget> {
  const focused = await focusedElement(tab.page, tab)
  if (focused === 'nothing') return NOTHING
  // A secret is not assumed of a focus that cannot be told: a key press types at most one character.
  return focused ? keyTarget(focused.tree, focused.node) : { ...UNREADABLE, sensitive: false }
}

/** Null when the action's element is gone. */
export async function reaching(tab: InspectedTab, action: PageAction): Promise<ActionTarget | null> {
  const ref = 'ref' in action ? action.ref : undefined
  if (!ref) return focusedTarget(tab)
  const found = await findRef(tab, ref)
  if (!found) return null
  const point = action.type === 'click' ? await middleOf(tab.session, found) : null
  const tree = await readTree(tab.session)
  const element = tree.node(await nodeOfObject(tab.session, found.objectId))
  if (!element) return null
  if (action.type === 'click') {
    return clickTarget(tree, element, point && tree.node(await nodeAt(tab.session, point)))
  }
  return action.type === 'key' ? keyTarget(tree, element) : fieldTarget(tree, element)
}
