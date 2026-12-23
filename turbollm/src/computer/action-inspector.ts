// What an action of the agent's would act on as the browser reports it now, and where a click would be made.
import type { CDPSession, Page } from 'puppeteer-core'
import { choicesAmong, clickTarget, fieldTarget, keyTarget, landsOn, NOTHING, UNREADABLE } from './action-target'
import { inputType } from './dom-controls'
import { focusedElement, nodeAt, nodeOfObject, type Point, readTree } from './dom-reading'
import type { DomNode, DomTree } from './dom-tree'
import { ignore } from './ignore'
import { pressedKey } from './keys'
import { elementFor, entryInGroup, entryInList, entryOfValue, keyMoves, radioFor } from './page-scripts'
import { callOf, helpedBy, type PageWorld, sourceOf } from './page-world'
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

/** The target with what a script run on the element says would be chosen. */
async function alsoChoosing(
  session: CDPSession, target: ActionTarget, tree: DomTree, on: Found, pick: string, wanted: string,
): Promise<ActionTarget> {
  const entry = await on.world.elementFrom(on.objectId, pick, wanted)
  const chosen = entry ? tree.node(await nodeOfObject(session, entry)) : null
  return chosen ? { ...target, choices: choicesAmong(tree, [chosen]) } : target
}

/** Which script knows what the key would choose on this element. */
function chooser(element: DomNode): typeof entryInList {
  if (element.tag === 'select') return entryInList
  return element.tag === 'input' && inputType(element) === 'radio' ? radioFor : entryInGroup
}

const pressing = (
  session: CDPSession, tree: DomTree, element: DomNode, on: Found, key: string,
): Promise<ActionTarget> =>
  alsoChoosing(session, keyTarget(tree, element), tree, on, helpedBy(keyMoves, chooser(element)), pressedKey(key))

async function focusedTarget(tab: InspectedTab, action: PageAction): Promise<ActionTarget> {
  const focused = await focusedElement(tab.page, tab)
  if (focused === 'nothing') return NOTHING
  // A secret is not assumed of a focus that cannot be told: a key press types at most one character.
  if (!focused) return { ...UNREADABLE, sensitive: false }
  const { tree, node } = focused
  if (action.type !== 'key' || node.tag === 'body' || node.tag === 'html') return keyTarget(tree, node)
  return pressing(focused.session, tree, node, focused, action.key)
}

/** Null when the action's element is gone. */
export async function reaching(tab: InspectedTab, action: PageAction): Promise<ActionTarget | null> {
  const ref = 'ref' in action ? action.ref : undefined
  if (!ref) return focusedTarget(tab, action)
  const found = await findRef(tab, ref)
  if (!found) return null
  const point = action.type === 'click' ? await middleOf(tab.session, found) : null
  const tree = await readTree(tab.session)
  const element = tree.node(await nodeOfObject(tab.session, found.objectId))
  if (!element) return null
  if (action.type === 'click') {
    return clickTarget(tree, element, point && tree.node(await nodeAt(tab.session, point)))
  }
  if (action.type === 'key') return pressing(tab.session, tree, element, found, action.key)
  const target = fieldTarget(tree, element)
  if (action.type !== 'select') return target
  return alsoChoosing(tab.session, target, tree, found, sourceOf(entryOfValue), action.value)
}
