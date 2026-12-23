// Functions that run inside a page. Each is sent to the browser as source, so it may use nothing outside itself.
// The DOM is typed loosely: the daemon is compiled without the DOM types.

export interface ScannedElement {
  ref: string
  kind: 'button' | 'link' | 'field' | 'select'
  name: string
  accessibleName?: string
  field?: { type?: string; autocomplete?: string; label?: string }
  form?: { method: 'get' | 'post'; action?: string; searchRole?: boolean; singleSearchBox?: boolean; byEnterOnly?: boolean }
  focused?: boolean
}

export interface Scan {
  elements: ScannedElement[]
  text: string
  next: number
}

/** How a control is named. The scan that judges a field and the pass that covers it in pictures both read it here,
 *  so a field judged sensitive is always covered. */
export function pageNaming() {
  const clean = (text: unknown) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
  const labelledBy = (el: any) => String(el.getAttribute('aria-labelledby') ?? '').split(/\s+/)
    .map((id) => (id ? el.getRootNode().getElementById(id)?.textContent ?? '' : '')).join(' ')
  const ariaName = (el: any) => clean(el.getAttribute('aria-label') || labelledBy(el) || el.getAttribute('title'))
  const labelText = (el: any) => clean([...(el.labels ?? [])].map((l: any) => l.innerText).join(' '))
  const fieldName = (el: any) =>
    labelText(el) || ariaName(el) || clean(el.getAttribute('placeholder') || el.getAttribute('name'))
  return { clean, ariaName, labelText, fieldName }
}

export type PageNaming = ReturnType<typeof pageNaming>

/** The visible interactive elements. A node keeps its ref for as long as the document lives, and a ref is never
 *  given to another node: `next` carries the count from document to document. */
export function scanPage(naming: PageNaming, next: number): Scan {
  const { clean, ariaName, labelText, fieldName } = naming
  const g = globalThis as any
  const state = (g.__turbollm ??= { refs: new WeakMap(), nodes: new Map() })
  const doc = g.document
  const SELECTOR = 'a[href],button,input:not([type=hidden]),textarea,select,summary,[onclick],[contenteditable=""],[contenteditable=true],' +
    '[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch]'
  const found: any[] = []
  const walk = (root: any) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.matches(SELECTOR)) found.push(el)
      if (el.shadowRoot) walk(el.shadowRoot)
    }
  }
  walk(doc)
  const visible = (el: any) => {
    if (el.type === 'file') return true
    const box = el.getBoundingClientRect()
    return box.width > 0 && box.height > 0 && g.getComputedStyle(el).visibility !== 'hidden'
  }
  const BUTTONS = ['button', 'submit', 'reset', 'image', 'checkbox', 'radio', 'file', 'range', 'color']
  const kindOf = (el: any) => {
    if (el.tagName === 'A') return 'link'
    if (el.tagName === 'SELECT') return 'select'
    if (el.tagName === 'TEXTAREA' || el.isContentEditable) return 'field'
    if (el.tagName === 'INPUT') return BUTTONS.includes(el.type) ? 'button' : 'field'
    return el.getAttribute('role') === 'link' ? 'link' : 'button'
  }
  const buttonText = (el: any) => {
    if (el.tagName !== 'INPUT') return clean(el.innerText)
    if (el.type === 'submit') return clean(el.value || 'Submit')
    if (el.type === 'image') return clean(el.alt)
    return clean(['button', 'reset'].includes(el.type) ? el.value : labelText(el))
  }
  const searchBox = (el: any) => el.type === 'search' || el.getAttribute('role') === 'searchbox' ||
    /search|^q$/i.test(`${el.name} ${el.getAttribute('aria-label') ?? ''} ${el.placeholder ?? ''}`.trim()) || el.name === 'q'
  const submits = (el: any, kind: string) => {
    if (kind === 'field') return el.tagName === 'INPUT'
    if (el.tagName === 'BUTTON') return el.type === 'submit'
    return el.tagName === 'INPUT' && (el.type === 'submit' || el.type === 'image')
  }
  // Enter in a box to tick, for one, sends the form it belongs to, though a click there does not.
  const sendsOnEnter = (el: any) => el.tagName === 'INPUT' && !['button', 'reset', 'file'].includes(el.type)
  const formOf = (el: any, kind: string) => {
    const form = el.form
    const byActivation = submits(el, kind)
    if (!form || !(byActivation || sendsOnEnter(el))) return undefined
    const method = String(el.getAttribute('formmethod') || form.getAttribute('method') || 'get').toLowerCase()
    const boxes = [...form.elements].filter((c: any) =>
      (c.tagName === 'INPUT' && !['hidden', 'submit', 'button', 'reset', 'image'].includes(c.type)) || c.tagName === 'TEXTAREA' || c.tagName === 'SELECT')
    return {
      method: (method === 'get' ? 'get' : 'post') as 'get' | 'post',
      action: String(el.getAttribute('formaction') || form.getAttribute('action') || ''),
      searchRole: !!form.closest('[role=search],search'),
      singleSearchBox: boxes.length === 1 && searchBox(boxes[0]),
      ...(byActivation ? {} : { byEnterOnly: true }),
    }
  }
  const focused = (el: any) => el.getRootNode().activeElement === el
  const refOf = (el: any): string => {
    let ref = state.refs.get(el)
    if (!ref) {
      ref = `e${next++}`
      state.refs.set(el, ref)
    }
    state.nodes.set(ref, el)
    return ref
  }
  const pressName = (el: any) => buttonText(el) || clean(el.querySelector('img[alt]')?.alt)
  const fieldOf = (el: any, label: string) =>
    ({ type: String(el.type ?? ''), autocomplete: String(el.getAttribute('autocomplete') ?? ''), label })
  const describe = (el: any): ScannedElement => {
    const kind = kindOf(el) as ScannedElement['kind']
    const aria = ariaName(el)
    const named = kind === 'field' || kind === 'select'
    const scanned: ScannedElement = { ref: refOf(el), kind, name: named ? fieldName(el) : pressName(el) }
    if (aria) scanned.accessibleName = aria
    if (named) scanned.field = fieldOf(el, scanned.name)
    const form = formOf(el, kind)
    if (form) scanned.form = form
    if (focused(el)) scanned.focused = true
    return scanned
  }
  const elements = found.filter(visible).slice(0, 200).map(describe)
  return { elements, text: String(doc.body?.innerText ?? '').slice(0, 6000), next }
}

export function elementFor(ref: string): unknown {
  const node = (globalThis as any).__turbollm?.nodes.get(ref)
  return node?.isConnected ? node : null
}

/** Whether a click at the element's middle would reach it, and not something laid over it. Runs on the element. */
export function isOnTop(this: any): boolean {
  const g = globalThis as any
  const box = this.getBoundingClientRect()
  const at = (root: any): any => {
    const hit = root.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
    return hit?.shadowRoot && hit.shadowRoot !== root ? at(hit.shadowRoot) ?? hit : hit
  }
  let hit = at(g.document)
  const labels = [...(this.labels ?? [])]
  while (hit) {
    if (hit === this || labels.includes(hit)) return true
    hit = hit.parentNode ?? hit.host
  }
  return false
}

/** Whether a key press would reach the element. Runs on the element. */
export function hasFocus(this: any): boolean {
  return this.getRootNode().activeElement === this
}

/** Focuses a field and selects what is in it, so inserted text replaces it. */
export function focusAndSelect(this: any): boolean {
  this.focus()
  if (typeof this.select === 'function') this.select()
  else (globalThis as any).getSelection().selectAllChildren(this)
  return this.getRootNode().activeElement === this
}

export function chooseOption(this: any, wanted: string): boolean {
  const g = globalThis as any
  const option = [...(this.options ?? [])].find((o: any) => o.value === wanted || o.text.trim() === wanted)
  if (!option) return false
  this.value = option.value
  this.dispatchEvent(new g.Event('input', { bubbles: true }))
  this.dispatchEvent(new g.Event('change', { bubbles: true }))
  return true
}

export interface FieldMark {
  type: string
  autocomplete: string
  label: string
}

/** Every text-like control of the document, open shadow roots included, remembered for hideFields. */
export function listFields({ fieldName }: PageNaming): FieldMark[] {
  const g = globalThis as any
  const fields: any[] = []
  const walk = (root: any) => {
    for (const el of root.querySelectorAll('*')) {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable) fields.push(el)
      if (el.shadowRoot) walk(el.shadowRoot)
    }
  }
  walk(g.document)
  g.__turbollmFields = fields
  return fields.map((el) => ({
    type: String(el.type ?? ''),
    autocomplete: String(el.getAttribute('autocomplete') ?? ''),
    label: fieldName(el),
  }))
}

/** Makes the listed fields invisible until showFields: nothing of them reaches a picture. */
export function hideFields(indexes: number[]): void {
  const g = globalThis as any
  g.__turbollmHidden = indexes.map((i) => {
    const el = g.__turbollmFields[i]
    const style = el.getAttribute('style')
    el.style.setProperty('transition', 'none', 'important')
    el.style.setProperty('visibility', 'hidden', 'important')
    return { el, style }
  })
}

export function showFields(): void {
  const g = globalThis as any
  for (const { el, style } of g.__turbollmHidden ?? []) {
    if (style === null) el.removeAttribute('style')
    else el.setAttribute('style', style)
  }
  g.__turbollmHidden = []
}
