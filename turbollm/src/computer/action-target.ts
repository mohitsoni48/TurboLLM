// What a click, a key press or typed text would act on, from the browser's own view of the document. Every control
// the event passes through counts, one risky or sensitive name is enough, and what cannot be told is said to be so.
import {
  attribute, describeControl, distinct, inputType, isControl, isFieldLike, isNative, labelledControl, namesOf,
} from './dom-controls'
import { ancestry, below, type DomNode, type DomTree, eventPath } from './dom-tree'
import type { ActionTarget, TargetControl } from './ports'
import { assessRisk, isSensitiveField } from './risk'

/** Nothing could be read about the target: it is asked about, and what would be typed is kept out of the record. */
export const UNREADABLE: ActionTarget = { name: '', controls: [], sensitive: true, unclassified: true }

/** A key press that reaches no element. */
export const NOTHING: ActionTarget = { name: '', controls: [], sensitive: false, unclassified: false }

const FRAMES = ['iframe', 'frame', 'object', 'embed']

/** The elements the event passes through, and what a label among them stands for. */
function reached(tree: DomTree, node: DomNode): DomNode[] {
  const path = eventPath(tree, node)
  const labelled = path.filter((n) => n.tag === 'label').flatMap((label) => labelledControl(label) ?? [])
  return [...path, ...labelled]
}

const controlsAmong = (tree: DomTree, nodes: readonly DomNode[]): TargetControl[] =>
  [...new Set(nodes)].filter(isControl).map((node) => describeControl(tree, node))

const nameOf = (controls: readonly TargetControl[]) => controls[0]?.names[0] ?? ''

/** Whether a click the browser would give to `hit` reaches `element`, its inside or its label. */
export const landsOn = (tree: DomTree, element: DomNode, hit: DomNode): boolean => reached(tree, hit).includes(element)

/** A click aimed at `element`, which the browser says would land on `hit`. */
export function clickTarget(tree: DomTree, element: DomNode, hit: DomNode | null): ActionTarget {
  const landed = hit && landsOn(tree, element, hit) ? reached(tree, hit) : []
  const controls = controlsAmong(tree, [...landed, ...reached(tree, element)])
  const unclassified = !hit || controls.length === 0 || FRAMES.includes(hit.tag) || hit.attributes.has('usemap')
  return { name: nameOf(controls), controls, sensitive: false, unclassified }
}

/** Every name the browser and the markup give a field, hosts of the shadow trees around it included. */
function fieldSources(tree: DomTree, node: DomNode): string[] {
  const hosts = ancestry(node).filter((n) => n !== node && n.shadow.length > 0)
  return distinct([node, ...hosts].flatMap((at) => [
    ...namesOf(tree, at),
    tree.accessible.get(at.id)?.description ?? '',
    ...['placeholder', 'aria-placeholder', 'name'].map((name) => attribute(at, name)),
  ]))
}

/** Whether what the node holds is a secret: any one source saying so is enough. */
function isSensitiveNode(tree: DomTree, node: DomNode): boolean {
  // Joined by a mark, so that two sources never read as one phrase.
  return isSensitiveField({
    type: inputType(node), autocomplete: attribute(node, 'autocomplete'), label: fieldSources(tree, node).join(' | '),
  })
}

/** The fields of the document that hold secrets. */
export const sensitiveFields = (tree: DomTree): DomNode[] =>
  tree.elements().filter((node) => isFieldLike(node) && isSensitiveNode(tree, node))

/** A key press on the element that has the focus. */
export function keyTarget(tree: DomTree, element: DomNode): ActionTarget {
  if (element.tag === 'body' || element.tag === 'html') return NOTHING
  const known = isNative(element)
  // A focused element of the page's own making is judged by what it says, though what it does is not known.
  const own = known || isControl(element) ? [] : [describeControl(tree, element)]
  const controls = [...own, ...controlsAmong(tree, reached(tree, element))]
  const sensitive = isFieldLike(element) && isSensitiveNode(tree, element)
  return { name: nameOf(controls), controls, sensitive, unclassified: !known }
}

/** Text typed, or an entry chosen, at `element`: into it, into a field inside it or into the one it labels. */
export function fieldTarget(tree: DomTree, element: DomNode): ActionTarget {
  const labelled = element.tag === 'label' ? labelledControl(element) : undefined
  const receiving = [element, ...below(element).filter(isFieldLike), ...(labelled ? [labelled] : [])]
  const controls = controlsAmong(tree, [element])
  return {
    name: nameOf(controls), controls, unclassified: false,
    sensitive: receiving.some((node) => isSensitiveNode(tree, node)),
  }
}

/** What has to be the same when the action is made as when it was judged. */
export function judgementOf(target: ActionTarget): string {
  const controls = target.controls.map((c) => [c.id, assessRisk({
    action: 'click', control: { kind: c.kind, name: c.names.join(' | ') }, submitsForm: c.form,
  }).signals])
  return JSON.stringify([controls, target.sensitive, target.unclassified])
}
