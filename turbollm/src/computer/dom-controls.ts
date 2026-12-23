// What an element of a DomTree is, every name it has, and the form activating it would send.
import { ancestry, below, type DomNode, type DomTree, scopeOf } from './dom-tree'
import type { TargetControl } from './ports'

const PRESSED_INPUTS = ['button', 'submit', 'reset', 'image', 'checkbox', 'radio', 'file', 'range', 'color']
const WIDGET_ROLES = ['button', 'link', 'checkbox', 'radio', 'tab', 'menuitem', 'option', 'switch']
const TEXT_ROLES = ['textbox', 'searchbox', 'combobox', 'spinbutton']
const LABELABLE = ['button', 'input', 'meter', 'output', 'progress', 'select', 'textarea']
const UNSEEN = ['script', 'style', 'noscript', 'template']

export const attribute = (node: DomNode, name: string): string => node.attributes.get(name) ?? ''
const roleOf = (node: DomNode) => attribute(node, 'role').trim().toLowerCase()
export const inputType = (node: DomNode) => attribute(node, 'type').toLowerCase()
const isEditable = (node: DomNode) =>
  ['', 'true', 'plaintext-only'].includes(node.attributes.get('contenteditable')?.toLowerCase() ?? 'false')
const isHiddenInput = (node: DomNode) => node.tag === 'input' && inputType(node) === 'hidden'

/** An element the browser itself knows how a key or click acts on. */
export function isNative(node: DomNode): boolean {
  if (['button', 'select', 'textarea', 'summary'].includes(node.tag)) return true
  if (node.tag === 'input') return !isHiddenInput(node)
  if (node.tag === 'a' || node.tag === 'area') return node.attributes.has('href')
  return isEditable(node) || WIDGET_ROLES.includes(roleOf(node))
}

export const isControl = (node: DomNode) =>
  node.tag !== 'html' && node.tag !== 'body' && (isNative(node) || node.attributes.has('onclick'))

function kindOf(node: DomNode): TargetControl['kind'] {
  if (node.tag === 'a' || node.tag === 'area') return 'link'
  if (node.tag === 'select') return 'select'
  if (node.tag === 'textarea' || isEditable(node)) return 'field'
  if (node.tag === 'input') return PRESSED_INPUTS.includes(inputType(node)) ? 'button' : 'field'
  return roleOf(node) === 'link' ? 'link' : 'button'
}

/** Text can be typed into it, or an entry chosen. */
export const isFieldLike = (node: DomNode) => {
  if (node.kind !== 'element' || isHiddenInput(node)) return false
  return node.tag === 'select' || TEXT_ROLES.includes(roleOf(node)) || (isNative(node) && kindOf(node) === 'field')
}

/** The text of a subtree, joined both ways: inline parts make one word, separate blocks do not. */
function textsOf(node: DomNode): string[] {
  const parts: string[] = []
  const walk = (at: DomNode) => {
    if (at.kind === 'text') parts.push(at.value)
    if (at.tag === 'img') parts.push(attribute(at, 'alt'))
    if (UNSEEN.includes(at.tag)) return
    for (const child of [...at.shadow, ...at.children]) walk(child)
  }
  walk(node)
  return [parts.join(''), parts.join(' ')]
}

function inScope(node: DomNode, id: string): DomNode | undefined {
  return id ? below(scopeOf(node)).find((other) => attribute(other, 'id') === id) : undefined
}

export function labelledControl(label: DomNode): DomNode | undefined {
  const named = attribute(label, 'for')
  if (named) return inScope(label, named)
  return below(label).find((n) => LABELABLE.includes(n.tag) && !isHiddenInput(n))
}

function labelsOf(node: DomNode): DomNode[] {
  const id = attribute(node, 'id')
  const pointing = id ? below(scopeOf(node)).filter((n) => n.tag === 'label' && attribute(n, 'for') === id) : []
  return [...ancestry(node).slice(1).filter((n) => n.tag === 'label'), ...pointing]
}

/** What a person or a screen reader can be told the element is called. */
export function namesOf(tree: DomTree, node: DomNode): string[] {
  const referred = attribute(node, 'aria-labelledby').split(/\s+/).flatMap((id) => {
    const found = inScope(node, id)
    return found ? textsOf(found) : []
  })
  return [
    tree.accessible.get(node.id)?.name ?? '',
    ...['aria-label', 'title', 'alt'].map((name) => attribute(node, name)),
    ...referred,
    ...labelsOf(node).flatMap(textsOf),
  ]
}

/** A control's names: its own, its text, and those of the parts inside it. */
function controlNames(tree: DomTree, node: DomNode): string[] {
  const kind = kindOf(node)
  const own = namesOf(tree, node)
  if (kind === 'field' || kind === 'select') return own
  const value = node.tag === 'input' ? [attribute(node, 'value')] : []
  const inner = below(node).flatMap((part) => ['aria-label', 'title', 'alt'].map((name) => attribute(part, name)))
  return [...own, ...value, ...textsOf(node), ...inner]
}

export const distinct = (names: readonly string[]) =>
  [...new Set(names.map((n) => n.replace(/\s+/g, ' ').trim()).filter(Boolean))]

/** What an entry, radio button or checkbox is shown or announced as. Its stored value is not a name. */
export const choiceNames = (tree: DomTree, node: DomNode): string[] =>
  distinct([...namesOf(tree, node), attribute(node, 'label'), ...textsOf(node)])

function formOwner(node: DomNode): DomNode | undefined {
  const named = node.attributes.get('form')
  if (named !== undefined) {
    const found = inScope(node, named)
    return found?.tag === 'form' ? found : undefined
  }
  const scope = scopeOf(node)
  return ancestry(node).find((n) => n.tag === 'form' && scopeOf(n) === scope)
}

/** Whether activating the element sends its form. */
function submits(node: DomNode): boolean {
  if (node.tag === 'button') return !['button', 'reset'].includes(inputType(node))
  if (node.tag !== 'input') return false
  return kindOf(node) === 'field' || ['submit', 'image'].includes(inputType(node))
}

const isSearchBox = (node: DomNode) =>
  inputType(node) === 'search' || roleOf(node) === 'searchbox' || attribute(node, 'name') === 'q'
  || /search|^q$/i.test(['name', 'aria-label', 'placeholder'].map((n) => attribute(node, n)).join(' ').trim())

const isBox = (node: DomNode) => node.tag === 'textarea' || node.tag === 'select'
  || (node.tag === 'input' && !['hidden', 'submit', 'button', 'reset', 'image'].includes(inputType(node)))

function formOf(node: DomNode): TargetControl['form'] {
  const byActivation = submits(node)
  // Enter in a box to tick, for one, sends the form it belongs to, though a click there does not.
  const sendsOnEnter = node.tag === 'input' && !['button', 'reset', 'file', 'hidden'].includes(inputType(node))
  if (!byActivation && !sendsOnEnter) return undefined
  const form = formOwner(node)
  if (!form) return undefined
  const boxes = below(scopeOf(form)).filter((n) => isBox(n) && formOwner(n) === form)
  const method = (attribute(node, 'formmethod') || attribute(form, 'method') || 'get').toLowerCase()
  return {
    method: method === 'get' ? 'get' : 'post',
    action: attribute(node, 'formaction') || attribute(form, 'action'),
    searchRole: ancestry(form).some((n) => n.tag === 'search' || roleOf(n) === 'search'),
    singleSearchBox: boxes.length === 1 && isSearchBox(boxes[0]),
    ...(byActivation ? {} : { byEnterOnly: true }),
  }
}

export function describeControl(tree: DomTree, node: DomNode): TargetControl {
  const form = formOf(node)
  return { id: node.id, kind: kindOf(node), names: distinct(controlNames(tree, node)), ...(form ? { form } : {}) }
}
