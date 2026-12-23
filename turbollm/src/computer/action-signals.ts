// Why an action must be asked about: from the element the model named and from the browser's own account of what the
// action reaches. One signal from either is enough.
import type { RiskSignal } from '../contract/computer'
import type { AgentAction } from './actions'
import { activationOf, characterOf } from './keys'
import type { ActionTarget, PageElement, PageObservation, TargetControl } from './ports'
import { assessRisk, isSensitiveField, readable } from './risk'

export type Actionable = Exclude<AgentAction, { tool: 'ask_user' | 'finish' }>

export interface Judged {
  action: Actionable
  page: PageObservation
  element?: PageElement
  /** The browser's own account of what the action reaches. */
  target?: ActionTarget | null
}

/** A scroll or a wait needs no account of what it reaches; a key that only moves about can choose what it moves to. */
export const reachesSomething = (action: Actionable) => ['click', 'type', 'select', 'press_key'].includes(action.tool)

export const isSecret = ({ element, target }: Pick<Judged, 'element' | 'target'>) =>
  (!!element?.field && isSensitiveField(element.field)) || !!target?.sensitive

function riskKind(action: Actionable): string {
  if (action.tool === 'press_key') return 'key'
  return action.tool === 'answer_dialog' ? 'dialog' : action.tool
}

const keyOf = (action: Actionable) => (action.tool === 'press_key' ? action.key : undefined)

/** Text goes to whatever receives it: a text typed, an entry chosen or one character pressed. */
const givesText = (action: Actionable) =>
  action.tool === 'type' || action.tool === 'select' || (action.tool === 'press_key' && characterOf(action.key) !== null)

/** A click submits from a button. Enter also submits from a field and from a box to tick. */
function submittedForm(action: Actionable, element?: Pick<PageElement, 'kind' | 'form'>): PageElement['form'] {
  const form = element?.form
  if (action.tool === 'press_key') {
    const pressed = activationOf(action.key)
    return pressed === 'Enter' || (pressed && !form?.byEnterOnly) ? form : undefined
  }
  const clicks = action.tool === 'click' && element?.kind !== 'field' && element?.kind !== 'select'
  return clicks && !form?.byEnterOnly ? form : undefined
}

function controlSignals(action: Actionable, control: Pick<PageElement, 'kind' | 'name' | 'accessibleName' | 'form'>): RiskSignal[] {
  return assessRisk({
    action: riskKind(action),
    key: keyOf(action),
    control: { kind: control.kind, name: control.name, accessibleName: control.accessibleName },
    submitsForm: submittedForm(action, control),
  }).signals
}

const inspected = (action: Actionable, { kind, names, form }: TargetControl) =>
  controlSignals(action, { kind, name: names.join(' | '), form })

/** What only the browser's account can tell. */
function targetSignals(action: Actionable, target: ActionTarget): RiskSignal[] {
  const the = { action: riskKind(action), key: keyOf(action) }
  const controls = target.controls.flatMap((control) => inspected(action, control))
  const choices = (target.choices ?? []).flatMap(({ kind, names }) =>
    assessRisk({ ...the, chooses: { kind, name: names.join(' | ') } }).signals)
  const typed: RiskSignal[] = givesText(action) && target.sensitive ? ['sensitive-field'] : []
  return [...controls, ...choices, ...typed, ...assessRisk({ ...the, unclassified: target.unclassified }).signals]
}

export function signalsOf({ action, page, element, target }: Judged): RiskSignal[] {
  const general = assessRisk({
    action: riskKind(action),
    key: keyOf(action),
    field: element?.field && { ...element.field, label: element.field.label ?? readable(element.name) },
    dialog: action.tool === 'answer_dialog' && page.dialog ? { kind: page.dialog.kind, accept: action.accept } : undefined,
    modelMarks: action.risky ? 'risky' : undefined,
  }).signals
  const found = [
    ...(element ? controlSignals(action, element) : []),
    ...(target ? targetSignals(action, target) : []),
    ...general,
  ]
  return [...new Set(found)]
}
