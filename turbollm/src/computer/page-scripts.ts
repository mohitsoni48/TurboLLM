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
  const searchBox = (el: any) => el.type === 'search' || el.getAttribute('role') === 'searchbox' ||
    /search|^q$/i.test(`${el.name} ${el.getAttribute('aria-label') ?? ''} ${el.placeholder ?? ''}`.trim()) || el.name === 'q'
  const isBox = (c: any) => c.tagName === 'TEXTAREA' || c.tagName === 'SELECT' ||
    (c.tagName === 'INPUT' && !['hidden', 'submit', 'button', 'reset', 'image'].includes(c.type))
  /** How a form is marked as a search: by a search role around it, or by holding one search box and nothing else. */
  const searchMarks = (form: any) => {
    const boxes = [...form.elements].filter(isBox)
    return { searchRole: !!form.closest('[role=search],search'), singleSearchBox: boxes.length === 1 && searchBox(boxes[0]) }
  }
  return { clean, ariaName, labelText, fieldName, searchMarks }
}

export type PageNaming = ReturnType<typeof pageNaming>

/** The visible interactive elements. A node keeps its ref for as long as the document lives, and a ref is never
 *  given to another node: `next` carries the count from document to document. */
export function scanPage(naming: PageNaming, next: number): Scan {
  const { clean, ariaName, labelText, fieldName, searchMarks } = naming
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
    return {
      method: (method === 'get' ? 'get' : 'post') as 'get' | 'post',
      action: String(el.getAttribute('formaction') || form.getAttribute('action') || ''),
      ...searchMarks(form),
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

/** The entry of the list that `wanted` means, by its stored value or its shown text. Runs on the list. */
export function entryOfValue(this: any, wanted: string): unknown {
  return [...(this.options ?? [])].find((o: any) => o.value === wanted || o.text.trim() === wanted) ?? null
}

/** Selects that very entry, which another with the same value is not. Runs on the entry. */
export function chooseEntry(this: any): boolean {
  const g = globalThis as any
  const list = this.closest('select')
  if (!list) return false
  list.selectedIndex = this.index
  list.dispatchEvent(new g.Event('input', { bubbles: true }))
  list.dispatchEvent(new g.Event('change', { bubbles: true }))
  return true
}

/** Where a key moves the choice to among entries, for the functions below that run with it. */
export function keyMoves() {
  /** The entry the key moves to from `at`, where -1 is before the first; nothing for a key that does not move. */
  return (key: string, entries: any[], at: number, page: number, wraps: boolean, textOf: (el: any) => string) => {
    const count = entries.length
    const onward = at + 1
    const back = at < 0 ? count - 1 : at - 1
    const targets: Record<string, number> = {
      Home: 0, End: count - 1, PageDown: at + page, PageUp: at - page,
      ArrowDown: onward, ArrowRight: onward, ArrowUp: back, ArrowLeft: back,
    }
    const target = targets[key]
    if (target !== undefined) {
      return entries[wraps ? (target + count) % count : Math.max(0, Math.min(count - 1, target))]
    }
    if ([...key].length !== 1) return undefined
    const after = [...entries.slice(at + 1), ...entries.slice(0, at + 1)]
    return after.find((el) => textOf(el).trim().toLowerCase().startsWith(key.toLowerCase()))
  }
}

export type KeyMoves = ReturnType<typeof keyMoves>

// The three below answer which entry, radio button or box a press of the key would choose, or null. Each runs on the
// element with the focus.

/** On a list of the browser's own. */
export function entryInList(this: any, movedTo: KeyMoves, key: string): unknown {
  const g = globalThis as any
  const listed = this.multiple || this.size > 1
  // Enter or Space on a closed list only opens it.
  if (key === 'Enter' || key === ' ') return listed ? this.selectedOptions[0] ?? null : null
  const open = [...this.options].filter((o: any) =>
    !o.disabled && !o.hidden && !o.closest('optgroup[disabled]') && g.getComputedStyle(o).display !== 'none')
  const at = open.filter((o: any) => o.index <= this.selectedIndex).length - 1
  const found = movedTo(key, open, at, listed ? Math.max(1, this.size - 1) : 3, false, (o) => o.label)
  return found && found !== this.options[this.selectedIndex] ? found : null
}

/** On a radio button of the browser's own: the arrows walk its group, round the ends. */
export function radioFor(this: any, _movedTo: KeyMoves, key: string): unknown {
  const g = globalThis as any
  if (key === 'Enter' || key === ' ') return this
  const onward = key === 'ArrowDown' || key === 'ArrowRight'
  if (!this.name || !(onward || key === 'ArrowUp' || key === 'ArrowLeft')) return null
  const group = [...this.getRootNode().querySelectorAll('input[type=radio]')].filter((r: any) =>
    r.name === this.name && r.form === this.form && !r.disabled && r.getClientRects().length > 0)
  const mirrored = (key === 'ArrowLeft' || key === 'ArrowRight') && g.getComputedStyle(this).direction === 'rtl'
  const step = onward !== mirrored ? 1 : -1
  const found: any = group[(group.indexOf(this) + step + group.length) % group.length]
  return found && found !== this ? found : null
}

/** On anything else: a list or group of the page's own is read as the usual keyboard pattern for its role. */
export function entryInGroup(this: any, movedTo: KeyMoves, key: string): unknown {
  const roleOf = (el: any) => String(el.getAttribute('role') ?? '').trim().toLowerCase()
  const activates = key === 'Enter' || key === ' '
  const ENTRIES = ['option', 'radio', 'checkbox', 'menuitem', 'menuitemcheckbox', 'menuitemradio']
  if (activates && (ENTRIES.includes(roleOf(this)) || this.type === 'checkbox')) return this
  const holder = this.closest('[role=radiogroup],[role=listbox],[role=menu],[role=menubar]')
  if (!holder) return null
  const role = roleOf(holder)
  const ITEMS: Record<string, string> = { radiogroup: '[role=radio]', listbox: '[role=option]' }
  const items = [...holder.querySelectorAll(ITEMS[role] ?? '[role^=menuitem]')]
  // A holder that keeps the focus itself says which entry is current.
  const current = () => this.getRootNode().getElementById(this.getAttribute('aria-activedescendant') ?? '') ??
    this.querySelector('[aria-selected=true],[aria-checked=true]')
  const active = holder === this ? current() : this
  if (activates) return holder === this ? active : null
  // The arrows of a menu move through it without choosing.
  if (!ITEMS[role]) return null
  const textOf = (item: any) => String(item.textContent)
  return movedTo(key, items, items.indexOf(active), 10, role === 'radiogroup', textOf) ?? null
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
