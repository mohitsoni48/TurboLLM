// Whether an action waits for approval. TurboLLM decides from the action and the real element; a model can only add
// a signal, never remove one, and nothing turns asking off. What a click, a key press or typed text would act on is
// read from the browser's own view of the document (its DOM protocol, so nothing the page's scripts computed). Every
// name an element has is read, one risky or sensitive one is enough, and what cannot be told is said to be so.
import type { RiskSignal } from '../contract/computer'
import type { ActionTarget, TargetControl } from './ports'

export interface FieldMarks {
  type?: string
  autocomplete?: string
  label?: string
}

export interface RiskInput {
  action: string
  control?: { kind: string; name: string; accessibleName?: string }
  field?: FieldMarks
  /** Set when this action submits a form. */
  submitsForm?: { method: string; searchRole?: boolean; singleSearchBox?: boolean }
  dialog?: { kind: string; accept: boolean }
  modelMarks?: string
  autoAllow?: boolean
  pageText?: string
}

/** Each risky word with its other forms. */
const WORD_FORMS: Record<string, string> = {
  send: 'sends sent sending', publish: 'publishes published publishing publication',
  delete: 'deletes deleted deleting deletion', remove: 'removes removed removing removal',
  buy: 'buys bought buying', pay: 'pays paid paying payment payments', order: 'orders ordered ordering',
  subscribe: 'subscribes subscribed subscribing subscription subscriptions',
  install: 'installs installed installing installation', post: 'posts posted posting',
  reply: 'replies replied replying', share: 'shares shared sharing', tweet: 'tweets tweeted tweeting',
  checkout: 'checkouts', purchase: 'purchases purchased purchasing',
  donate: 'donates donated donating donation donations', book: 'books booked booking bookings',
  confirm: 'confirms confirmed confirming confirmation', erase: 'erases erased erasing erasure',
  trash: 'trashes trashed trashing', discard: 'discards discarded discarding',
  unsubscribe: 'unsubscribes unsubscribed unsubscribing',
}

const RISKY_NAMES = [
  ...Object.keys(WORD_FORMS), 'submit order', 'place order', 'cancel subscription', 'add to system', 'add to browser',
]

const PHRASE_FORMS: Record<string, string> = {
  submit: 'submits submitted submitting', place: 'places placed placing', cancel: 'cancels canceled cancelled cancelling canceling',
  subscription: 'subscriptions', add: 'adds added adding',
}

const formsOf = (word: string) => [word, ...(WORD_FORMS[word] ?? PHRASE_FORMS[word] ?? '').split(' ')]

/** Characters that change nothing a reader sees, so cannot split a word to hide it. */
const INVISIBLE = /\u00AD|\u034F|[\u0600-\u0605\u061C\u06DD\u070F\u08E2\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB\u{E0000}-\u{E007F}]/gu
/** Spaces, punctuation and symbols. Listed by range, as above, so that letters of every script stay in their word. */
const WORD_BREAK = /[\s!-/:-@[-`{-~\u00A1-\u00BF\u2000-\u2BFF\u3000-\u303F\uD800-\uDFFF\u{1F000}-\u{1FAFF}]+/u

export function readable(name: string): string {
  return name.replace(INVISIBLE, '').trim()
}

function namesRisk(name: string): boolean {
  // An invisible character may stand inside a word or between two: read the name both ways.
  return [readable(name), name.replace(INVISIBLE, ' ')].some(namesRiskyWords)
}

function namesRiskyWords(text: string): boolean {
  const words = text.normalize('NFKC').toLowerCase().split(WORD_BREAK).filter(Boolean)
  return RISKY_NAMES.some((entry) => {
    const phrase = entry.split(' ').map(formsOf)
    return words.some((_, at) => phrase.every((forms, i) => forms.includes(words[at + i])))
  })
}

const SENSITIVE_AUTOCOMPLETE = /(^|\s)(cc-[a-z-]+|one-time-code|current-password|new-password)(\s|$)/i
const SENSITIVE_LABEL = /\b(password|passcode|passphrase|pin|card number|credit card|debit card|cvv|cvc|security code|one[- ]?time (code|password|passcode)|otp|verification code|passport|social security|ssn|national insurance|national id|identity (card|number)|tax id|aadhaar|driver'?s licen[cs]e|iban)\b/i

export function isSensitiveField(field: FieldMarks): boolean {
  if (field.type?.toLowerCase() === 'password') return true
  if (SENSITIVE_AUTOCOMPLETE.test(field.autocomplete ?? '')) return true
  return SENSITIVE_LABEL.test(readable(field.label ?? ''))
}

function activationSignals({ control, submitsForm }: RiskInput): RiskSignal[] {
  const signals: RiskSignal[] = []
  if (control && control.kind !== 'field') {
    const names = [control.name, control.accessibleName ?? '']
    if (names.some(namesRisk)) signals.push('name')
    if (control.kind === 'button' && !names.some(readable)) signals.push('unnamed-button')
  }
  const searches = submitsForm?.method === 'get' && (submitsForm.searchRole || submitsForm.singleSearchBox)
  if (submitsForm && !searches) signals.push('form')
  return signals
}

export function assessRisk(input: RiskInput): { asks: boolean; signals: RiskSignal[] } {
  const { action, field, dialog } = input
  const signals = action === 'click' || action === 'key' ? activationSignals(input) : []
  if ((action === 'type' || action === 'select') && field && isSensitiveField(field)) signals.push('sensitive-field')
  if (action === 'dialog' && dialog?.kind === 'confirm' && dialog.accept) signals.push('confirm-dialog')
  if (input.modelMarks === 'risky') signals.push('model-marked')
  return { asks: signals.length > 0, signals }
}

// ── The document as the DOM protocol describes it ──────────────────────────────────────────────────────────────

/** A node as the DOM protocol reports it: closed shadow roots and the documents of frames of this process included.
 *  A cross-origin frame is another process, and its element is there without its document. */
export interface ProtocolNode {
  backendNodeId: number
  nodeType: number
  localName: string
  nodeValue: string
  attributes?: string[]
  frameId?: string
  shadowRootType?: string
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

/** The element and every element around it, in its own document. */
function ancestry(node: DomNode): DomNode[] {
  const found: DomNode[] = []
  for (let at: DomNode | null = node; at && at.kind !== 'document'; at = at.parent) {
    if (at.kind === 'element') found.push(at)
  }
  return found
}

/** The document or shadow root whose ids and forms the node is among. */
function scopeOf(node: DomNode): DomNode {
  let at = node
  while (at.parent && at.kind !== 'document' && at.kind !== 'shadow-root') at = at.parent
  return at
}

/** Every node under `node`, shadow trees included, frames' documents not. */
function below(node: DomNode): DomNode[] {
  return [...node.shadow, ...node.children].flatMap((child) => [child, ...below(child)])
}

// ── What an element is and what it is called ───────────────────────────────────────────────────────────────────

/** Nothing could be read about the target: it is asked about, and what would be typed is kept out of the record. */
export const UNREADABLE: ActionTarget = { name: '', controls: [], sensitive: true, unclassified: true }

/** A key press that reaches no element. */
export const NOTHING: ActionTarget = { name: '', controls: [], sensitive: false, unclassified: false }

const PRESSED_INPUTS = ['button', 'submit', 'reset', 'image', 'checkbox', 'radio', 'file', 'range', 'color']
const WIDGET_ROLES = ['button', 'link', 'checkbox', 'radio', 'tab', 'menuitem', 'option', 'switch']
const TEXT_ROLES = ['textbox', 'searchbox', 'combobox', 'spinbutton']
const LABELABLE = ['button', 'input', 'meter', 'output', 'progress', 'select', 'textarea']
const UNSEEN = ['script', 'style', 'noscript', 'template']
const FRAMES = ['iframe', 'frame', 'object', 'embed']

const attribute = (node: DomNode, name: string): string => node.attributes.get(name) ?? ''
const roleOf = (node: DomNode) => attribute(node, 'role').trim().toLowerCase()
const inputType = (node: DomNode) => attribute(node, 'type').toLowerCase()
const isEditable = (node: DomNode) =>
  ['', 'true', 'plaintext-only'].includes(node.attributes.get('contenteditable')?.toLowerCase() ?? 'false')
const isHiddenInput = (node: DomNode) => node.tag === 'input' && inputType(node) === 'hidden'

/** An element the browser itself knows how a key or click acts on. */
function isNative(node: DomNode): boolean {
  if (['button', 'select', 'textarea', 'summary'].includes(node.tag)) return true
  if (node.tag === 'input') return !isHiddenInput(node)
  if (node.tag === 'a' || node.tag === 'area') return node.attributes.has('href')
  return isEditable(node) || WIDGET_ROLES.includes(roleOf(node))
}

const isControl = (node: DomNode) =>
  node.tag !== 'html' && node.tag !== 'body' && (isNative(node) || node.attributes.has('onclick'))

function kindOf(node: DomNode): TargetControl['kind'] {
  if (node.tag === 'a' || node.tag === 'area') return 'link'
  if (node.tag === 'select') return 'select'
  if (node.tag === 'textarea' || isEditable(node)) return 'field'
  if (node.tag === 'input') return PRESSED_INPUTS.includes(inputType(node)) ? 'button' : 'field'
  return roleOf(node) === 'link' ? 'link' : 'button'
}

const isFieldLike = (node: DomNode) => {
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

function labelledControl(label: DomNode): DomNode | undefined {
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
function namesOf(tree: DomTree, node: DomNode): string[] {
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
  const inner = below(node).flatMap((part) => ['aria-label', 'title'].map((name) => attribute(part, name)))
  return [...own, ...value, ...textsOf(node), ...inner]
}

const distinct = (names: readonly string[]) => [...new Set(names.map((n) => n.replace(/\s+/g, ' ').trim()).filter(Boolean))]

// ── The form an activation would send ──────────────────────────────────────────────────────────────────────────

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

// ── What an action reaches ─────────────────────────────────────────────────────────────────────────────────────

function describe(tree: DomTree, node: DomNode): TargetControl {
  const form = formOf(node)
  return { id: node.id, kind: kindOf(node), names: distinct(controlNames(tree, node)), ...(form ? { form } : {}) }
}

/** The element, every one around it, and what a label among them stands for. */
function reached(node: DomNode): DomNode[] {
  const chain = ancestry(node)
  const labelled = chain.filter((n) => n.tag === 'label').flatMap((label) => labelledControl(label) ?? [])
  return [...chain, ...labelled]
}

const controlsAmong = (tree: DomTree, nodes: readonly DomNode[]): TargetControl[] =>
  [...new Set(nodes)].filter(isControl).map((node) => describe(tree, node))

const nameOf = (controls: readonly TargetControl[]) => controls[0]?.names[0] ?? ''

/** A click aimed at `element`, which the browser says would land on `hit`. A click that lands on neither the
 *  element, its inside nor its label is refused when it is made, so only the element is judged then. */
export function clickTarget(tree: DomTree, element: DomNode, hit: DomNode | null): ActionTarget {
  const landed = hit && reached(hit).includes(element) ? reached(hit) : []
  const controls = controlsAmong(tree, [...landed, ...reached(element)])
  const unclassified = !hit || controls.length === 0 || FRAMES.includes(hit.tag)
  return { name: nameOf(controls), controls, sensitive: false, unclassified }
}

/** Enter or Space on the element that has the focus. */
export function keyTarget(tree: DomTree, element: DomNode): ActionTarget {
  if (element.tag === 'body' || element.tag === 'html') return NOTHING
  const known = isNative(element)
  // A focused element of the page's own making is judged by what it says, though what it does is not known.
  const own = known || isControl(element) ? [] : [describe(tree, element)]
  const controls = [...own, ...controlsAmong(tree, reached(element))]
  return { name: nameOf(controls), controls, sensitive: false, unclassified: !known }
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
